"""Wyniki NBA i NHL z API-Sports (ten sam klucz co piłka, osobne adresy i osobny limit 100 zapytań na dobę dla każdej dyscypliny).

Dwa zapytania na ligę: wczoraj i dziś według UTC, bo mecze w USA kończą się po północy. Zapisujemy tylko zakończone mecze.
Wynik końcowy liczy się z dogrywką i karnymi; w NHL osobno wynik po 60 minutach, bo część zakładów kończy się wtedy.
"""
from __future__ import annotations

import os
import re
import unicodedata
from datetime import datetime, timedelta, timezone

import requests

from football.results import Api, ApiError

URLS = {"nba": "https://v1.basketball.api-sports.io", "nhl": "https://v1.hockey.api-sports.io"}
DONE = {"nba": {"FT", "AOT"}, "nhl": {"FT", "AOT", "AP"}}
# Te same skróty co w kursach (workers/shared/nba.ts).
TEAMS = {"nba": {
    "ATL": "hawks", "BOS": "celtics", "BKN": "nets", "CHA": "hornets", "CHI": "bulls", "CLE": "cavaliers", "DAL": "mavericks", "DEN": "nuggets", "DET": "pistons", "GSW": "warriors",
    "HOU": "rockets", "IND": "pacers", "LAC": "clippers", "LAL": "lakers", "MEM": "grizzlies", "MIA": "heat", "MIL": "bucks", "MIN": "timberwolves", "NOP": "pelicans", "NYK": "knicks",
    "OKC": "thunder", "ORL": "magic", "PHI": "76ers|sixers", "PHX": "suns", "POR": "blazers", "SAC": "kings", "SAS": "spurs", "TOR": "raptors", "UTA": "jazz", "WAS": "wizards"}, "nhl": {
    "ANA": "ducks", "BOS": "bruins", "BUF": "sabres", "CAR": "hurricanes", "CBJ": "blue jackets", "CGY": "flames", "CHI": "blackhawks", "COL": "avalanche", "DAL": "stars", "DET": "red wings",
    "EDM": "oilers", "FLA": "panthers", "LAK": "kings", "MIN": "wild", "MTL": "canadiens", "NJD": "devils", "NSH": "predators", "NYI": "islanders", "NYR": "rangers", "OTT": "senators",
    "PHI": "flyers", "PIT": "penguins", "SEA": "kraken", "SJS": "sharks", "STL": "blues", "TBL": "lightning", "TOR": "maple leafs", "UTA": "mammoth|hockey club", "VAN": "canucks",
    "VGK": "knights", "WPG": "jets", "WSH": "capitals"}}


def code(name: str, league: str) -> str | None:
    n = re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode().lower()).strip()
    hits = [c for c, r in TEAMS[league].items() if re.search(rf"(^| )({r})$", n)]
    return hits[0] if len(hits) == 1 else None


def _pair(text) -> tuple[int, int] | None:
    m = re.fullmatch(r"\s*(\d+)\s*-\s*(\d+)\s*", str(text or ""))
    return (int(m[1]), int(m[2])) if m else None


def parse(g: dict, league: str, unknown: set[str] | None = None) -> dict | None:
    if g["league"]["name"].strip().upper() != league.upper() or g["status"]["short"] not in DONE[league]:
        return None
    h, a = (code(g["teams"][s]["name"], league) for s in ("home", "away"))
    if not h or not a or h == a:  # np. Mecz Gwiazd
        if unknown is not None:
            unknown |= {g["teams"][s]["name"] for s, c in (("home", h), ("away", a)) if not c}
        return None
    sc, h60, a60 = g["scores"], None, None
    hs, as_ = (sc[s]["total"] if league == "nba" else sc[s] for s in ("home", "away"))
    if hs is None or as_ is None:
        return None
    if league == "nhl":
        p = g.get("periods") or {}
        three = [_pair(p.get(k)) for k in ("first", "second", "third")]
        if all(three):
            h60, a60 = sum(x[0] for x in three), sum(x[1] for x in three)
        pen = _pair(p.get("penalties"))
        if hs == as_ and pen and pen[0] != pen[1]:  # karne: zwycięzca dostaje jednego gola
            hs, as_ = hs + (pen[0] > pen[1]), as_ + (pen[1] > pen[0])
        # Dogrywka tylko po remisie; inaczej źródło jest niespójne i wyniku po 60 minutach nie zapisujemy.
        if h60 is not None and ((g["status"]["short"] == "FT") != (h60 != a60) or (h60 != a60 and (h60, a60) != (hs, as_))):
            h60 = a60 = None
    if hs == as_:
        return None
    return {"league": league, "id": str(g["id"]), "start": g["date"], "home": h, "away": a, "hs": hs, "as": as_, "h60": h60, "a60": a60, "finish": g["status"]["short"]}


def collect(api: Api, league: str, now: datetime) -> tuple[list[dict], set[str]]:
    rows, unknown = {}, set()
    for back in (1, 0):
        day = (now - timedelta(days=back)).date().isoformat()
        try:
            games = api.get("/games", date=day)
        except (ApiError, requests.RequestException) as e:
            print(f"::warning::{league.upper()} {day}: {e}")
            continue
        rows |= {r["id"]: r for r in (parse(g, league, unknown) for g in games) if r}
    return list(rows.values()), unknown


SAVE = """INSERT INTO public.us_results AS o (league, source_match_id, start_at, home, away, hs, "as", h60, a60, finish)
VALUES (%(league)s, %(id)s, %(start)s, %(home)s, %(away)s, %(hs)s, %(as)s, %(h60)s, %(a60)s, %(finish)s)
ON CONFLICT (league, source_match_id) DO UPDATE SET start_at = excluded.start_at, hs = excluded.hs, "as" = excluded."as",
  h60 = COALESCE(excluded.h60, o.h60), a60 = COALESCE(excluded.a60, o.a60), finish = excluded.finish, fetched_at = now()"""
MISSING = """SELECT DISTINCT m.home, m.away FROM public.{0}_matches m WHERE m.start_at BETWEEN now() - interval '60 hours' AND now() - interval '30 hours'
AND NOT EXISTS (SELECT 1 FROM public.us_results r WHERE r.league = '{0}' AND r.home = m.home AND r.away = m.away AND abs(extract(epoch FROM r.start_at - m.start_at)) < 43200)"""


def main():
    key = os.environ.get("API_SPORTS_KEY")
    if not key:
        print("::notice::Brak sekretu API_SPORTS_KEY — wyniki NBA i NHL nie są pobierane.")
        return
    import psycopg
    now = datetime.now(timezone.utc)
    for league, url in URLS.items():
        api = Api(key, url=url)
        rows, unknown = collect(api, league, now)
        with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c, c.cursor() as cur:
            if rows:
                cur.executemany(SAVE, rows)
            missing = cur.execute(MISSING.format(league)).fetchall()
        print(f"{league.upper()}: zapisane {len(rows)}, zapytania {api.used}, zostało {api.left}")
        if unknown:
            print(f"::warning::{league.upper()}: nieznane drużyny {sorted(unknown)}")
        if missing:
            print(f"::warning::{league.upper()}: bez wyniku {[f'{a}@{h}' for h, a in missing]}")


if __name__ == "__main__":
    main()
