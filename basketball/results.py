"""Wyniki NBA, Euroligi i NHL z API-Sports (ten sam klucz co piłka, osobne adresy i osobny limit 100 zapytań na dobę dla każdej dyscypliny).

Dwa zapytania na ligę: wczoraj i dziś według UTC, bo mecze w USA kończą się po północy. Zapisujemy tylko zakończone mecze.
Euroliga (29.12.2026, 22:16) jest w tej samej odpowiedzi co NBA, więc nie kosztuje dodatkowych zapytań.
Wynik końcowy liczy się z dogrywką i karnymi; w NHL osobno wynik po 60 minutach, bo część zakładów kończy się wtedy.
"""
from __future__ import annotations

import os
import re
import unicodedata
from datetime import datetime, timedelta, timezone

import requests

from football.results import PAUSED, Api, ApiError
from standings import euroleague

URLS = {"nba": "https://v1.basketball.api-sports.io", "nhl": "https://v1.hockey.api-sports.io"}
ALSO = {"nba": ("euroleague",)}  # ligi z tej samej odpowiedzi
DONE = {"nba": {"FT", "AOT"}, "euroleague": {"FT", "AOT"}, "nhl": {"FT", "AOT", "AP"}}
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
    if league == "euroleague": return euroleague.code(name)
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
    sc, h60, a60, q1h, q1a = g["scores"], None, None, None, None
    hs, as_ = (sc[s]["total"] if league != "nhl" else sc[s] for s in ("home", "away"))
    if hs is None or as_ is None:
        return None
    if league == "nba":  # pierwsza kwarta: rozliczanie typów na 1. kwartę
        q1h, q1a = (sc[s].get("quarter_1") for s in ("home", "away"))
        if q1h is None or q1a is None:
            q1h = q1a = None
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
    return {"league": league, "id": str(g["id"]), "start": g["date"], "home": h, "away": a, "hs": hs, "as": as_, "h60": h60, "a60": a60, "q1h": q1h, "q1a": q1a, "finish": g["status"]["short"]}


def collect(api: Api, league: str, now: datetime, also: dict | None = None) -> tuple[list[dict], set[str]]:
    """also: liga z tej samej odpowiedzi -> (mecze, nieznane drużyny); uzupełniane w miejscu."""
    rows, unknown = {}, set()
    for back in (1, 0):
        day = (now - timedelta(days=back)).date().isoformat()
        try:
            games = api.get("/games", date=day)
        except (ApiError, requests.RequestException) as e:
            print(f"::warning::{league.upper()} {day}: {e}")
            continue
        rows |= {r["id"]: r for r in (parse(g, league, unknown) for g in games) if r}
        for other, (found, odd) in (also or {}).items(): found |= {r["id"]: r for r in (parse(g, other, odd) for g in games) if r}
    return list(rows.values()), unknown


SAVE = """INSERT INTO public.us_results AS o (league, source_match_id, start_at, home, away, hs, "as", h60, a60, q1h, q1a, finish)
VALUES (%(league)s, %(id)s, %(start)s, %(home)s, %(away)s, %(hs)s, %(as)s, %(h60)s, %(a60)s, %(q1h)s, %(q1a)s, %(finish)s)
ON CONFLICT (league, source_match_id) DO UPDATE SET start_at = excluded.start_at, hs = excluded.hs, "as" = excluded."as",
  h60 = COALESCE(excluded.h60, o.h60), a60 = COALESCE(excluded.a60, o.a60), q1h = COALESCE(excluded.q1h, o.q1h), q1a = COALESCE(excluded.q1a, o.q1a), finish = excluded.finish, fetched_at = now()"""
# Ten sam mecz może być z API-Sports i z zapasu (us/backup.py, standings/euroleague.py): pierwszeństwo ma API-Sports.
# Mecze z opublikowanymi typami: aktualna godzina startu, potem wynik (typy rozlicza wyzwalacz w bazie).
MOVE = """UPDATE public.sport_matches s SET start_at = m.start_at, updated_at = now() FROM public.{0}_matches m
WHERE s.sport = '{0}' AND s.result IS NULL AND s.start_at > now() AND m.provider = s.refs->0->>'provider' AND m.provider_match_id = s.refs->0->>'id' AND m.last_seen > now() - interval '1 day' AND m.start_at <> s.start_at"""
SETTLE = """UPDATE public.sport_matches s SET result = x.res, result_at = now(), updated_at = now()
FROM (SELECT DISTINCT ON (league, home, away, (start_at - interval '10 hours')::date) league, home, away, start_at, jsonb_strip_nulls(jsonb_build_object('status', 'final', 'home', hs, 'away', "as", 'home60', h60, 'away60', a60, 'home_q1', q1h, 'away_q1', q1a, 'players', players, 'source', 'api-sports')) AS res FROM public.us_results
  ORDER BY league, home, away, (start_at - interval '10 hours')::date, source_match_id ~ '^(zapas|wiki)-') x
WHERE s.sport = '{0}' AND x.league = s.sport AND x.home = s.home_key AND x.away = s.away_key AND abs(extract(epoch FROM x.start_at - s.start_at)) < 43200 AND s.result IS DISTINCT FROM x.res"""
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
        api, also = Api(key, url=url), {x: ({}, set()) for x in ALSO.get(league, ())}
        rows, unknown = ([], set()) if PAUSED else collect(api, league, now, also)  # wstrzymane: samo rozliczanie z zapisanych wyników
        for name, found, odd in ((league, rows, unknown), *((x, list(r.values()), u) for x, (r, u) in also.items())):
            with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c, c.cursor() as cur:
                if found:
                    cur.executemany(SAVE, found)
                cur.execute(MOVE.format(name))
                settled = cur.execute(SETTLE.format(name)).rowcount
                missing = cur.execute(MISSING.format(name)).fetchall()
            print(f"{name.upper()}: zapisane {len(found)}, mecze z typami rozliczone {settled}, zapytania {api.used}, zostało {api.left}")
            if odd:
                print(f"::warning::{name.upper()}: nieznane drużyny {sorted(odd)}")
            if missing:
                print(f"::warning::{name.upper()}: bez wyniku {[f'{a}@{h}' for h, a in missing]}")


if __name__ == "__main__":
    main()
