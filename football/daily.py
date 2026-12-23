"""Prognozy na nadchodzące mecze z bazy, sygnały kursowe i rozliczenie wyników. Uruchamiane w pipeline (2x na dobę).

Prognoza zmienia się tylko do rozpoczęcia meczu. Sygnał zapisujemy raz, z kursem z chwili wykrycia.
"""
from __future__ import annotations

import json
import os

import pandas as pd

from football.data import load
from football.predict import VERSION, predict
from football.results import merge

FIXTURES = """SELECT m.provider, m.provider_match_id, m.league, m.start_at, m.home, m.away,
  json_object_agg(o.pick, o.price::float8) FILTER (WHERE o.active), json_object_agg(o.pick, o.open_price::float8) FILTER (WHERE o.active)
  FROM public.football_matches m JOIN public.football_odds o USING (provider, provider_match_id)
  WHERE m.start_at > now() + interval '5 minutes' GROUP BY m.provider, m.provider_match_id"""
SAVE = """INSERT INTO public.football_predictions AS p (provider, provider_match_id, model, home_team, away_team, p_home, p_away, p_over25, p_under25, p_btts_yes, p_btts_no)
  SELECT %(provider)s, %(match_id)s, %(model)s, %(home)s, %(away)s, %(p_home)s, %(p_away)s, %(p_over25)s, %(p_under25)s, %(p_btts_yes)s, %(p_btts_no)s
  FROM public.football_matches m WHERE m.provider = %(provider)s AND m.provider_match_id = %(match_id)s AND m.start_at > now()
  ON CONFLICT (provider, provider_match_id, model) DO UPDATE SET home_team = excluded.home_team, away_team = excluded.away_team, p_home = excluded.p_home, p_away = excluded.p_away,
    p_over25 = excluded.p_over25, p_under25 = excluded.p_under25, p_btts_yes = excluded.p_btts_yes, p_btts_no = excluded.p_btts_no, predicted_at = now()"""
SIGNAL = """INSERT INTO public.football_signals (provider, provider_match_id, model, type, pick, price, detail)
  SELECT p.provider, p.provider_match_id, p.model, %(type)s, %(pick)s, %(price)s, %(detail)s::jsonb FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
  WHERE p.provider = %(provider)s AND p.provider_match_id = %(match_id)s AND p.model = %(model)s AND m.start_at > now() ON CONFLICT DO NOTHING"""
OPEN = """SELECT p.provider, p.provider_match_id, p.model, m.league, m.start_at, p.home_team, p.away_team
  FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id) WHERE p.hg IS NULL AND m.start_at < now() - interval '2 hours'"""


def settle(archive: pd.DataFrame, waiting: list[tuple]) -> list[dict]:
    """Wynik z archiwum po lidze, drużynach i dacie (±1 dzień: strefa czasowa). Brak lub dwa pasujące mecze = czeka."""
    out = []
    recent = archive[archive["date"] >= archive["date"].max() - pd.Timedelta(days=120)]
    for provider, match_id, model, league, start, home, away in waiting:
        day = pd.Timestamp(start).tz_convert("Europe/London").tz_localize(None).normalize()
        g = recent[(recent["Div"] == league) & (recent["Home"] == home) & (recent["Away"] == away) & ((recent["date"] - day).abs() <= pd.Timedelta(days=1))]
        if len(g) == 1:
            out.append({"provider": provider, "match_id": match_id, "model": model, "hg": int(g["HG"].iloc[0]), "ag": int(g["AG"].iloc[0])})
    return out


def rows_to_save(fixtures: list[tuple], result: dict) -> tuple[list[dict], list[dict]]:
    odds = {f"{f[0]}:{f[1]}": f[6] or {} for f in fixtures}
    saves, signals = [], []
    for p in result["predictions"]:
        provider, match_id = p["id"].split(":", 1)
        key = {"provider": provider, "match_id": match_id, "model": result["model"]}
        saves.append({**key, "home": p["home"], "away": p["away"], **{f"p_{k}": v for k, v in p["p"].items()}})
        signals += [{**key, "type": s["type"], "pick": s["pick"], "price": odds[p["id"]][s["pick"]], "detail": json.dumps({k: v for k, v in s.items() if k not in ("type", "pick")})} for s in p["signals"]]
    return saves, signals


def main():
    import psycopg
    dsn = os.environ["NEON_DATABASE_URL"]
    with psycopg.connect(dsn) as c:
        fixtures = c.execute(FIXTURES).fetchall()
        waiting = c.execute(OPEN).fetchall()
        api = [dict(zip(("league", "date", "home", "away", "hg", "ag", "hs", "as", "hst", "ast"), r)) for r in c.execute(
            """SELECT league, match_date::text, home, away, hg, ag, hs, "as", hst, ast FROM public.football_results""").fetchall()]
    archive, unknown = merge(load(), api)   # bez otwartego połączenia: baza może w tym czasie spać
    result = predict([{"id": f"{p}:{i}", "league": lg, "start": s.isoformat(), "home": h, "away": a, "odds": o or {}, "open": b or {}} for p, i, lg, s, h, a, o, b in fixtures], archive)
    saves, signals = rows_to_save(fixtures, result)
    done = settle(archive, waiting)
    with psycopg.connect(dsn) as c, c.cursor() as cur:
        if saves:
            cur.executemany(SAVE, saves)
        if signals:
            cur.executemany(SIGNAL, signals)
        if done:
            cur.executemany("UPDATE public.football_predictions SET hg = %(hg)s, ag = %(ag)s, settled_at = now() WHERE provider = %(provider)s AND provider_match_id = %(match_id)s AND model = %(model)s AND hg IS NULL", done)
    # Repozytorium jest publiczne: w logach liczby i nazwy do słownika, bez prognoz.
    print(f"model {VERSION}: mecze {len(fixtures)}, prognozy {len(saves)}, sygnały {len(signals)}, rozliczone {len(done)} z {len(waiting)}")
    for s in result["skipped"]:
        print(f"::warning::pominięty {s['league']} {s['home']} - {s['away']}: {s['reason']} {', '.join(s['missing'])}")
    for n in unknown:
        print(f"::warning::nieznana drużyna w wynikach API: {n}")


if __name__ == "__main__":
    main()
