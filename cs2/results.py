"""Mecze i wyniki CS2 z PandaScore (za zgodą PandaScore udzieloną właścicielowi) do tabeli cs2_matches i do rozliczania typów.

Każde uruchomienie: nadchodzące, trwające i ostatnio zakończone mecze. Potem dociąga historię wstecz do premiery CS2,
od najstarszego zapisanego meczu; przerwane pobieranie (limit tempa) dokończy następne uruchomienie.
Repozytorium jest publiczne: w logach tylko liczby.
"""
from __future__ import annotations

import json
import os
import time
from datetime import datetime, timedelta, timezone

import requests

URL = "https://api.pandascore.co/csgo/matches"
SINCE = "2023-09-27T00:00:00Z"  # premiera CS2; wcześniejsze mecze to inna gra
PAGES = 450                     # stron historii na uruchomienie (100 meczów każda); limit planu to 1000 zapytań na godzinę
WAIT = (30, 60, 120)            # sekund przerwy po odpowiedzi 429
HISTORY_DONE = "2023-10-15T00:00:00Z"  # najstarszy mecz sprzed tej daty = historia kompletna
RECENT = timedelta(days=4)


class Api:
    def __init__(self, key: str, session=None, pause: float = 1.0, wait: tuple = WAIT):
        self.s, self.pause, self.used, self.wait = session or requests.Session(), pause, 0, wait
        self.headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}

    def pages(self, kind: str, limit: int, **params):
        for n in range(1, limit + 1):
            if self.used:
                time.sleep(self.pause)
            self.used += 1
            for rest in (*self.wait, None):
                r = self.s.get(f"{URL}/{kind}", params={"page[size]": 100, "page[number]": n, **params}, headers=self.headers, timeout=30)
                if r.status_code != 429 or rest is None:
                    break
                time.sleep(rest)
            r.raise_for_status()
            rows = r.json()
            yield rows
            if len(rows) < 100:
                return


def parse(m: dict) -> dict | None:
    teams = [o["opponent"] for o in m.get("opponents") or [] if o.get("opponent") and o.get("type", "Team") == "Team"]
    start = m.get("begin_at") or m.get("scheduled_at")
    if len(teams) != 2 or teams[0]["id"] == teams[1]["id"] or not start:  # drużyny jeszcze nieznane
        return None
    maps = {r["team_id"]: r["score"] for r in m.get("results") or []}
    done = m["status"] == "finished"
    h, a = (maps.get(t["id"]) if done else None for t in teams)
    tour, serie = m.get("tournament") or {}, m.get("serie") or {}
    return {"id": m["id"], "league": (m.get("league") or {}).get("name") or "CS2", "tournament": " ".join(x for x in (serie.get("full_name"), tour.get("name")) if x), "tier": tour.get("tier"),
            "start": start, "best_of": m.get("number_of_games"), "home_id": teams[0]["id"], "away_id": teams[1]["id"], "home": teams[0]["name"], "away": teams[1]["name"],
            "status": m["status"], "hm": h, "am": a, "winner": m.get("winner_id") if done else None, "forfeit": bool(m.get("forfeit"))}


def outcome(r: dict) -> dict | None:
    """Wynik do rozliczenia typów; None = mecz trwa albo dane są niespójne (wtedy decyduje admin)."""
    if r["status"] == "canceled":
        return {"status": "cancelled", "source": "pandascore"}
    if r["status"] != "finished":
        return None
    if r["forfeit"]:
        return {"status": "walkover", "source": "pandascore"}
    h, a = r["hm"], r["am"]
    if h is None or a is None or h + a == 0:
        return None
    if (r["winner"] == r["home_id"]) != (h > a) or (r["winner"] == r["away_id"]) != (a > h):
        return None
    if h != a and r["best_of"] and r["best_of"] % 2 and max(h, a) != r["best_of"] // 2 + 1:  # niedokończony mecz
        return None
    return {"status": "final", "home": h, "away": a, "source": "pandascore"}


SAVE = """INSERT INTO public.cs2_matches (id, league, tournament, tier, start_at, best_of, home_id, away_id, home, away, status, home_maps, away_maps, winner_id, forfeit)
VALUES (%(id)s, %(league)s, %(tournament)s, %(tier)s, %(start)s, %(best_of)s, %(home_id)s, %(away_id)s, %(home)s, %(away)s, %(status)s, %(hm)s, %(am)s, %(winner)s, %(forfeit)s)
ON CONFLICT (id) DO UPDATE SET league = excluded.league, tournament = excluded.tournament, tier = excluded.tier, start_at = excluded.start_at, best_of = excluded.best_of, home_id = excluded.home_id,
  away_id = excluded.away_id, home = excluded.home, away = excluded.away, status = excluded.status, home_maps = excluded.home_maps, away_maps = excluded.away_maps, winner_id = excluded.winner_id,
  forfeit = excluded.forfeit, fetched_at = now()"""
# Kolejność drużyn w typie jest z chwili publikacji; gdy źródło ją zamieni, wynik odwracamy.
TIPPED = "SELECT id::text, match_key, home_key, away_key FROM public.sport_matches WHERE sport = 'cs2' AND start_at > now() - interval '30 days'"
MOVE = "UPDATE public.sport_matches SET start_at = %s, updated_at = now() WHERE id = %s::uuid AND result IS NULL AND start_at <> %s::timestamptz"
SETTLE = "UPDATE public.sport_matches SET result = %s::jsonb, result_at = now(), updated_at = now() WHERE id = %s::uuid AND result IS DISTINCT FROM %s::jsonb"


def settle(tipped: list[tuple], rows: dict[str, dict]) -> tuple[list[tuple], list[tuple], list[str]]:
    moves, results, odd = [], [], []
    for uid, key, home, away in tipped:
        r = rows.get(key)
        if not r:
            continue
        ids = (str(r["home_id"]), str(r["away_id"]))
        if set(ids) != {home, away}:  # inna drużyna niż przy publikacji
            odd.append(key)
            continue
        o = outcome(r)
        if o is None:
            if r["status"] in ("not_started", "postponed"):
                moves.append((r["start"], uid, r["start"]))
            continue
        if o["status"] == "final" and ids != (home, away):
            o = {**o, "home": o["away"], "away": o["home"]}
        s = json.dumps(o)
        results.append((s, uid, s))
    return moves, results, odd


def main():
    key = os.environ.get("PANDASCORE_API_KEY")
    if not key:
        print("::notice::Brak sekretu PANDASCORE_API_KEY — mecze CS2 nie są pobierane.")
        return
    import psycopg
    dsn = os.environ["NEON_DATABASE_URL"]
    with psycopg.connect(dsn) as c:
        oldest = c.execute("SELECT min(start_at) FROM public.cs2_matches WHERE status = 'finished'").fetchone()[0]
        tipped = c.execute(TIPPED).fetchall()
    api, now = Api(key), datetime.now(timezone.utc)
    iso = lambda t: t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    raw, soon = {}, iso(now + timedelta(days=1))
    jobs = [("upcoming", 5, {"sort": "begin_at"}), ("running", 2, {}), ("past", 10, {"sort": "-begin_at", "range[begin_at]": f"{iso(now - RECENT)},{soon}"})]
    if oldest is None or iso(oldest) > HISTORY_DONE:
        jobs.append(("past", PAGES, {"sort": "-begin_at", "range[begin_at]": f"{SINCE},{iso(oldest) if oldest else soon}"}))
    try:
        for kind, limit, params in jobs:
            for page in api.pages(kind, limit, **params):
                raw |= {m["id"]: m for m in page}
    except requests.RequestException as e:  # bez adresu i nagłówków w logu
        print(f"::warning::PandaScore: {type(e).__name__} {getattr(e.response, 'status_code', '')}; zapisuję to, co pobrane")
    rows = [r for r in map(parse, raw.values()) if r]
    moves, results, odd = settle(tipped, {str(r["id"]): r for r in rows})
    with psycopg.connect(dsn) as c, c.cursor() as cur:
        if rows:
            cur.executemany(SAVE, rows)
        if moves:
            cur.executemany(MOVE, moves)
        if results:
            cur.executemany(SETTLE, results)
    print(f"CS2: zapisane {len(rows)}, bez drużyn {len(raw) - len(rows)}, zakończone {sum(r['status'] == 'finished' for r in rows)}, mecze z typami {len(tipped)}, z wynikiem {len(results)}, zapytania {api.used}")
    if odd:
        print(f"::warning::CS2: zmienione drużyny w {len(odd)} meczach z typami, rozlicz ręcznie")


if __name__ == "__main__":
    main()
