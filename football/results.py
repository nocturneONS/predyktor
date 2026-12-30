"""Wyniki i statystyki meczów z API-Football (plan Free) do tabeli football_results.

Ograniczenia planu Free: 100 zapytań na dobę, 10 na minutę, daty tylko od wczoraj do jutra, bez zapytań o cały bieżący
sezon i bez listy id. Dlatego: 1 zapytanie o wczorajszy dzień, potem po 1 na każdy zakończony mecz z naszych lig bez statystyk.
Dzień pominięty przez dłużej niż dobę trzeba uzupełnić plikiem CSV. Druga próba w ciągu doby dociąga tylko braki.
"""
from __future__ import annotations

import os
import time
from datetime import datetime, timedelta, timezone

import requests

URL = "https://v3.football.api-sports.io"
LEAGUES = {39: "E0", 40: "E1", 179: "SC0", 78: "D1", 135: "I1", 140: "SP1", 61: "F1", 88: "N1", 144: "B1", 94: "P1", 203: "T1", 197: "G1", 253: "MLS"}
RESERVE = 10          # zapas dziennego limitu
# Konto zawieszone od 29.12.2026 (między 21:33 a 22:31). Póki serwis go nie odwiesi, nie wysyłamy żadnych zapytań: ponawianie z serwerów GitHuba może tylko zaszkodzić.
# Wyniki idą z zapasu: piłka z CSV, NBA i NHL z us/backup.py, Euroliga z Wikipedii. Po odwieszeniu ustawić False.
PAUSED = True
PAUSE = 6.5           # sekund między zapytaniami (limit 10 na minutę)


class ApiError(RuntimeError):
    pass


class Api:
    def __init__(self, key, session=None, pause=PAUSE, url=URL):
        self.url = url
        self.s, self.pause, self.used, self.left = session or requests.Session(), pause, 0, None
        self.headers = {"x-apisports-key": key}

    def get(self, path, **params):
        if self.used:
            time.sleep(self.pause)
        self.used += 1
        r = self.s.get(self.url + path, params=params, headers=self.headers, timeout=30)
        r.raise_for_status()
        left = r.headers.get("x-ratelimit-requests-remaining")
        self.left = int(left) if left and left.isdigit() else self.left
        body = r.json()
        if body.get("errors"):  # API zwraca błędy planu i limitu z kodem 200
            raise ApiError(str(body["errors"])[:300])
        return body["response"]


def parse(f: dict) -> dict | None:
    """Tylko zakończone mecze ligowe z pełnym wynikiem po 90 minutach."""
    league = LEAGUES.get(f["league"]["id"])
    if not league or f["fixture"]["status"]["short"] != "FT" or f["goals"]["home"] is None or f["goals"]["away"] is None:
        return None
    row = {"id": str(f["fixture"]["id"]), "league": league, "date": f["fixture"]["date"][:10], "home": f["teams"]["home"]["name"], "away": f["teams"]["away"]["name"],
           "hg": f["goals"]["home"], "ag": f["goals"]["away"], "hs": None, "as": None, "hst": None, "ast": None}
    side = {f["teams"]["home"]["id"]: ("hs", "hst"), f["teams"]["away"]["id"]: ("as", "ast")}
    for t in f.get("statistics") or []:
        keys = side.get(t["team"]["id"])
        got = {s["type"]: s["value"] for s in t["statistics"]}
        if keys:
            row[keys[0]], row[keys[1]] = got.get("Total Shots"), got.get("Shots on Goal")
    return row


def collect(api: Api, day: str, have: set[str]) -> list[dict]:
    listed = [r for r in map(parse, api.get("/fixtures", date=day)) if r]
    rows = []
    for r in listed:
        if r["id"] in have:
            continue
        if api.left is not None and api.left <= RESERVE:
            print(f"::warning::API-Football: dzienny limit na wyczerpaniu, {len(listed) - len(rows)} meczów bez statystyk")
            rows.append(r)
            continue
        try:
            full = api.get("/fixtures", id=r["id"])
            r = (parse(full[0]) if full else None) or r
        except (ApiError, requests.RequestException) as e:
            print(f"::warning::API-Football: brak statystyk meczu {r['id']}: {e}")
        rows.append(r)
    return rows


QUICK = ("wikipedia", "odds-api")  # szybkie wyniki bez statystyk; plik CSV ma nad nimi pierwszeństwo
SAVE = """INSERT INTO public.football_results AS o (source, source_match_id, league, match_date, home, away, hg, ag, hs, "as", hst, ast)
VALUES ('api-football', %(id)s, %(league)s, %(date)s, %(home)s, %(away)s, %(hg)s, %(ag)s, %(hs)s, %(as)s, %(hst)s, %(ast)s)
ON CONFLICT (source, source_match_id) DO UPDATE SET hg = excluded.hg, ag = excluded.ag, hs = COALESCE(excluded.hs, o.hs), "as" = COALESCE(excluded."as", o."as"),
  hst = COALESCE(excluded.hst, o.hst), ast = COALESCE(excluded.ast, o.ast), fetched_at = now()"""


def merge(archive, rows: list[dict]):
    """Archiwum CSV + nowsze wyniki z API i z Wikipedii (source). Zwraca (tabela, nierozpoznane nazwy). Kolumna src: skąd jest wynik."""
    import pandas as pd

    from football.names import index, match
    out, unknown = [], set(); archive = archive.assign(src="football")
    for lg, g in archive.groupby("Div"):
        now = g[g["season"] == g["season"].max()]
        ix, last = index(lg, set(now["Home"]) | set(now["Away"])), g["date"].max()
        for r in sorted(rows, key=lambda r: r.get("source") in QUICK):
            wiki = r.get("source") in QUICK
            if r["league"] != lg or (pd.Timestamp(r["date"]) <= last and not wiki):
                continue
            h, a = match(ix, r["home"]), match(ix, r["away"])
            if not h or not a:
                unknown |= {f"{lg}: {n}" for n, t in ((r["home"], h), (r["away"], a)) if not t}
                continue
            # Wikipedia bywa szybsza niż CSV tego samego dnia, więc zamiast daty liczy się, czy ten mecz już mamy (z CSV albo z API).
            if wiki and (((now["Home"] == h) & (now["Away"] == a) & ((now["date"] - pd.Timestamp(r["date"])).abs() <= pd.Timedelta(days=4))).any()
                         or any(o["Home"] == h and o["Away"] == a and abs((o["date"] - pd.Timestamp(r["date"])).days) <= 4 for o in out)):
                continue
            out.append({"src": r["source"] if wiki else "football", "Div": lg, "date": pd.Timestamp(r["date"]), "Home": h, "Away": a, "HG": r["hg"], "AG": r["ag"], "HS": r["hs"], "AS": r["as"],
                        "HST": r["hst"], "AST": r["ast"], "season": now["season"].max()})
    if not out:
        return archive, sorted(unknown)
    new = pd.DataFrame(out)
    new[["HG", "AG", "HS", "AS", "HST", "AST"]] = new[["HG", "AG", "HS", "AS", "HST", "AST"]].astype(float)
    d = pd.concat([archive, new], ignore_index=True).sort_values(["date", "Div", "Home"], kind="stable").reset_index(drop=True)
    return d, sorted(unknown)


def main():
    key = os.environ.get("API_SPORTS_KEY")
    if not key:
        print("::notice::Brak sekretu API_SPORTS_KEY — wyniki piłkarskie nie są pobierane.")
        return
    if PAUSED:
        print("::notice::API-Sports wstrzymane (konto zawieszone): wyniki piłkarskie z Wikipedii (football.wiki), a potem z CSV football-data.co.uk.")
        return
    import psycopg
    day = (datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat()
    with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c:
        have = {r[0] for r in c.execute("SELECT source_match_id FROM public.football_results WHERE source = 'api-football' AND match_date BETWEEN %s::date - 1 AND %s::date + 1 AND hst IS NOT NULL AND ast IS NOT NULL", (day, day))}
    api = Api(key)
    rows = collect(api, day, have)   # bez otwartego połączenia: baza może w tym czasie spać
    if rows:
        with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c, c.cursor() as cur:
            cur.executemany(SAVE, rows)
    print(f"{day}: zapisane {len(rows)}, bez statystyk {sum(r['hst'] is None for r in rows)}, wcześniej pobrane {len(have)}, zapytania {api.used}, zostało {api.left}")


if __name__ == "__main__":
    main()
