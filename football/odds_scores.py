"""Wyniki z The Odds API: MLS stale, inne ligi jako zapas (właściciel, 30.12.2026, 14:06, 14:11 i 14:20).

MLS: Wikipedia nie ma siatki wyników, a football-data.co.uk odświeża się zwykle dwa razy w tygodniu. Pytamy, gdy jakikolwiek mecz z oferty czeka na wynik.
Pozostałe ligi: tylko gdy na wynik czeka opublikowany typ, a pierwsze źródło (Wikipedia, Kaggle, MoneyPuck, nflverse) go nie podało. Dlatego ten krok stoi za tamtymi.
Darmowy plan: 500 kredytów miesięcznie. Jedno zapytanie zwraca wszystkie mecze ligi z 3 ostatnich dni i kosztuje 2 kredyty; dwa przebiegi dziennie, ok. 1:00 i 13:00. MLS to najwyżej 124 kredyty na miesiąc.
Poniżej RESERVE kredytów zapas się wyłącza, żeby starczyło na MLS. Tenisa, CS2 i Formuły 1 to źródło nie rozlicza.

Zapis: piłka do football_results (source = 'odds-api'), rozlicza football.daily; plik CSV ma pierwszeństwo. NBA, NHL, NFL i Euroliga wprost do sport_matches i tylko tam, gdzie wyniku nie ma:
gdy główne źródło poda pełny wynik (kwarty, 60 minut, zawodnicy), zastąpi on ten. Zakłady, którym tych liczb brakuje, czekają na główne źródło.
Klucz jest tylko w sekrecie ODDS_API_KEY; bez niego krok nic nie robi. Regulamin (odczyt 30.12.2026) pozwala na użycie komercyjne i przechowywanie; zabrania odsprzedaży samych danych.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime

MLS = {"MLS": "soccer_usa_mls"}
FOOTBALL = {"E0": "soccer_epl", "E1": "soccer_efl_champ", "SC0": "soccer_spl", "D1": "soccer_germany_bundesliga", "I1": "soccer_italy_serie_a", "SP1": "soccer_spain_la_liga", "F1": "soccer_france_ligue_one", "N1": "soccer_netherlands_eredivisie",
            "B1": "soccer_belgium_first_div", "P1": "soccer_portugal_primeira_liga", "T1": "soccer_turkey_super_league", "G1": "soccer_greece_super_league"}
OTHER = {"nba": "basketball_nba", "nhl": "icehockey_nhl", "nfl": "americanfootball_nfl", "euroleague": "basketball_euroleague"}
URL = "https://api.the-odds-api.com/v4/sports/"
RESERVE = 150
# Play-off MLS: nie wiemy, czy wynik obejmuje dogrywkę, a zakłady są na 90 minut. Takie mecze rozlicza plik CSV albo admin.
PLAYOFFS = [("2027-05-09", "2027-06-30")]
WAITING_MLS = """SELECT count(*) FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
  WHERE m.league = 'MLS' AND p.hg IS NULL AND m.start_at BETWEEN now() - interval '3 days' AND now() - interval '135 minutes'"""
# Typ bez wyniku. Piłka: jeśli Wikipedia już zapisała mecz, rozliczy go za chwilę football.daily, więc nie pytamy.
WAITING = """SELECT DISTINCT CASE WHEN s.sport = 'football' THEN split_part(s.match_key, '|', 1) ELSE s.sport END FROM public.sport_matches s
  WHERE s.result IS NULL AND s.sport IN ('football', 'nba', 'nhl', 'nfl', 'euroleague') AND s.start_at BETWEEN now() - interval '3 days' AND now() - interval '4 hours'
    AND NOT (s.sport = 'football' AND EXISTS (SELECT 1 FROM public.football_results r WHERE r.league = split_part(s.match_key, '|', 1) AND r.home = s.home_key AND r.away = s.away_key AND abs(r.match_date - s.start_at::date) <= 1))"""
SAVE = """INSERT INTO public.football_results AS o (source, source_match_id, league, match_date, home, away, hg, ag) VALUES ('odds-api', %(id)s, %(league)s, %(date)s, %(home)s, %(away)s, %(hg)s, %(ag)s)
ON CONFLICT (source, source_match_id) DO UPDATE SET hg = excluded.hg, ag = excluded.ag, match_date = excluded.match_date, fetched_at = now() WHERE (o.hg, o.ag, o.match_date) IS DISTINCT FROM (excluded.hg, excluded.ag, excluded.match_date)"""
SETTLE = """UPDATE public.sport_matches s SET result = jsonb_build_object('status', 'final', 'home', x.hs, 'away', x.as_, 'source', 'odds-api'), result_at = now(), updated_at = now()
  FROM jsonb_to_recordset(%s::jsonb) AS x(home text, away text, start timestamptz, hs int, as_ int)
  WHERE s.sport = %s AND s.result IS NULL AND s.home_key = x.home AND s.away_key = x.away AND abs(extract(epoch FROM x.start - s.start_at)) < 43200"""


def finished(games: list[dict]) -> list[tuple[dict, int, int]]:
    """Tylko zakończone mecze z wynikiem obu drużyn."""
    out = []
    for g in games:
        got = {s.get("name"): str(s.get("score") or "") for s in g.get("scores") or []}; h, a = got.get(g["home_team"], ""), got.get(g["away_team"], "")
        if g.get("completed") is True and h.isdigit() and a.isdigit(): out.append((g, int(h), int(a)))
    return out


def rows(league: str, games: list[dict]) -> list[dict]:
    """Piłka. Dzień według Londynu, tak jak w pliku CSV i w football.daily."""
    from zoneinfo import ZoneInfo
    out = []
    for g, h, a in finished(games):
        day = datetime.fromisoformat(g["commence_time"].replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/London")).date().isoformat()
        if league == "MLS" and any(x <= day <= y for x, y in PLAYOFFS): continue
        out.append(dict(id=str(g["id"]), league=league, date=day, home=g["home_team"], away=g["away_team"], hg=h, ag=a))
    return out


def team(sport: str, name: str) -> str | None:
    if sport == "nfl":
        from standings.nfl import NAMES
        return {v.lower(): k for k, v in NAMES.items()}.get(re.sub(r"\s+", " ", name).strip().lower())
    from basketball.results import code
    return code(name, sport)


def others(sport: str, games: list[dict]) -> tuple[list[dict], list[str]]:
    """Mecze ze skrótami drużyn i nazwy, których nie znamy. Remis w koszykówce i hokeju znaczy, że w wyniku brakuje dogrywki albo karnych: pomijamy."""
    out, odd = [], []
    for g, h, a in finished(games):
        x, y = team(sport, g["home_team"]), team(sport, g["away_team"]); odd += [n for n, t in ((g["home_team"], x), (g["away_team"], y)) if not t]
        if x and y and x != y and (h != a or sport == "nfl"): out.append(dict(home=x, away=y, start=g["commence_time"], hs=h, as_=a))
    return out, sorted(set(odd))


class Service:
    """Adres zawiera klucz, więc treści błędu nigdy nie wypisujemy: logi są publiczne."""

    def __init__(self, key: str): self.key, self.left, self.used = key, None, 0

    def get(self, path: str, **params):
        import requests
        try: r = requests.get(URL + path, params={"apiKey": self.key, **params}, timeout=30)
        except requests.RequestException as e: print(f"::warning::The Odds API: brak odpowiedzi ({type(e).__name__})"); return None
        left = r.headers.get("x-requests-remaining") or ""
        if re.fullmatch(r"\d+(\.\d+)?", left): self.left = float(left)
        if r.status_code != 200: print(f"::warning::The Odds API: kod {r.status_code}, zostało kredytów {left or 'nie wiadomo'}"); return None
        return r.json()

    def scores(self, sport: str): self.used += 1; return self.get(f"{sport}/scores/", daysFrom=3)


def main() -> None:
    key = os.environ.get("ODDS_API_KEY")
    if not key: print("::notice::Brak sekretu ODDS_API_KEY: bez wyników z The Odds API, zostają pozostałe źródła."); return
    import psycopg
    connect = lambda: psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30)
    with connect() as c: mls, late = c.execute(WAITING_MLS).fetchone()[0], {r[0] for r in c.execute(WAITING).fetchall()}
    plan = [(k, s) for k, s in (MLS | FOOTBALL | OTHER).items() if k in late or (k == "MLS" and mls)]
    api = Service(key)
    if api.get("") is None: return  # lista dyscyplin jest darmowa: sprawdza klucz i mówi, ile zostało kredytów
    if not plan: print(f"The Odds API: klucz działa, nic nie czeka na wynik, bez płatnego zapytania; zostało kredytów {api.left}"); return
    for league, sport in plan:
        if league not in MLS and (api.left is None or api.left < RESERVE): print(f"::warning::{league}: typ czeka na wynik, ale zapasowe zapytania są wstrzymane, zostało kredytów {api.left}"); continue
        games = api.scores(sport)
        if games is None: continue
        with connect() as c, c.cursor() as cur:
            if league in OTHER: found, odd = others(league, games); done = cur.execute(SETTLE, (json.dumps(found), league)).rowcount if found else 0
            else:
                found, odd, done = rows(league, games), [], None
                if found: cur.executemany(SAVE, found)
        print(f"{league}: zakończone mecze {len(found)}" + ("" if done is None else f", mecze z typami rozliczone {done}") + (f", nieznane drużyny {odd}" if odd else ""))
    print(f"The Odds API: zapytania {api.used}, zostało kredytów {api.left}")


if __name__ == "__main__":
    main()
