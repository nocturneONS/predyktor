"""Prognozy na nadchodzące mecze z bazy, sygnały kursowe i rozliczenie wyników. Uruchamiane w pipeline (2x na dobę).

Prognoza zmienia się tylko do rozpoczęcia meczu. Sygnał zapisujemy raz, z kursem z chwili wykrycia.
"""
from __future__ import annotations

import json
import os

import pandas as pd

from football.data import load, with_extra
from football.names import match
from football.predict import VERSION, predict, team_names
from football.results import merge

# Tylko polscy bukmacherzy (25.12.2026): prognoza łączy kursy wielu firm, a kursy z innego kraju to osobny rynek.
FIXTURES = """SELECT m.provider, m.provider_match_id, m.league, m.start_at, m.home, m.away,
  json_object_agg(o.pick, o.price::float8) FILTER (WHERE o.active), json_object_agg(o.pick, o.open_price::float8) FILTER (WHERE o.active)
  FROM public.football_matches m JOIN public.football_odds o USING (provider, provider_match_id)
  WHERE m.start_at > now() + interval '5 minutes' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = 'pl' AND active) GROUP BY m.provider, m.provider_match_id"""
SAVE = """INSERT INTO public.football_predictions AS p (provider, provider_match_id, model, home_team, away_team, p_home, p_away, p_over25, p_under25, p_btts_yes, p_btts_no)
  SELECT %(provider)s, %(match_id)s, %(model)s, %(home)s, %(away)s, %(p_home)s, %(p_away)s, %(p_over25)s, %(p_under25)s, %(p_btts_yes)s, %(p_btts_no)s
  FROM public.football_matches m WHERE m.provider = %(provider)s AND m.provider_match_id = %(match_id)s AND m.start_at > now()
  ON CONFLICT (provider, provider_match_id, model) DO UPDATE SET home_team = excluded.home_team, away_team = excluded.away_team, p_home = excluded.p_home, p_away = excluded.p_away,
    p_over25 = excluded.p_over25, p_under25 = excluded.p_under25, p_btts_yes = excluded.p_btts_yes, p_btts_no = excluded.p_btts_no, predicted_at = now()"""
# Jeden sygnał na mecz, typ i kierunek, nawet gdy później najlepszy kurs da inny bukmacher.
SIGNAL = """INSERT INTO public.football_signals (provider, provider_match_id, model, type, pick, price, detail)
  SELECT p.provider, p.provider_match_id, p.model, %(type)s, %(pick)s, %(price)s, %(detail)s::jsonb FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
  WHERE p.provider = %(provider)s AND p.provider_match_id = %(match_id)s AND p.model = %(model)s AND m.start_at > now()
    AND NOT EXISTS (SELECT 1 FROM public.football_signals s JOIN public.football_predictions q USING (provider, provider_match_id, model) JOIN public.football_matches n USING (provider, provider_match_id)
      WHERE s.type = %(type)s AND s.pick = %(pick)s AND s.model = p.model AND n.league = m.league AND q.home_team = p.home_team AND q.away_team = p.away_team AND abs(extract(epoch FROM n.start_at - m.start_at)) < 129600)
  ON CONFLICT DO NOTHING"""
OPEN = """SELECT p.provider, p.provider_match_id, p.model, m.league, m.start_at, p.home_team, p.away_team
  FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id) WHERE p.hg IS NULL AND m.start_at < now() - interval '2 hours'"""

# Mecze z opublikowanymi typami (sport_matches): nazwy ujednolicone jak w prognozach.
TIPPED = """SELECT 'tip', id::text, 'tip', split_part(match_key, '|', 1), start_at, home_key, away_key FROM public.sport_matches WHERE sport = 'football' AND start_at < now() - interval '2 hours'
  AND (result IS NULL OR (result->>'source' IN ('wikipedia', 'odds-api') AND start_at > now() - interval '21 days'))"""
MOVE_TIPPED = """UPDATE public.sport_matches s SET start_at = m.start_at, updated_at = now() FROM public.football_matches m
  WHERE s.sport = 'football' AND s.result IS NULL AND s.start_at > now() AND m.provider = s.refs->0->>'provider' AND m.provider_match_id = s.refs->0->>'id' AND m.start_at <> s.start_at"""
SETTLE_TIPPED = """UPDATE public.sport_matches SET result = jsonb_build_object('status', 'final', 'home', %(hg)s::int, 'away', %(ag)s::int, 'source', %(src)s::text), result_at = now(), updated_at = now()
  -- Szybki wynik (Wikipedia, The Odds API) poprawiamy, gdy plik CSV poda inny.
  WHERE id = %(match_id)s::uuid AND (result IS NULL OR (result->>'source' IN ('wikipedia', 'odds-api') AND %(src)s = 'football' AND ((result->>'home')::int, (result->>'away')::int) IS DISTINCT FROM (%(hg)s::int, %(ag)s::int)))"""


def settle(archive: pd.DataFrame, waiting: list[tuple]) -> list[dict]:
    """Wynik z archiwum po lidze, drużynach i dacie (±1 dzień: strefa czasowa). Brak lub dwa pasujące mecze = czeka."""
    out = []
    recent = archive[archive["date"] >= archive["date"].max() - pd.Timedelta(days=120)]
    for provider, match_id, model, league, start, home, away in waiting:
        day = pd.Timestamp(start).tz_convert("Europe/London").tz_localize(None).normalize()
        g = recent[(recent["Div"] == league) & (recent["Home"] == home) & (recent["Away"] == away) & ((recent["date"] - day).abs() <= pd.Timedelta(days=1))]
        if len(g) == 1:
            out.append({"provider": provider, "match_id": match_id, "model": model, "hg": int(g["HG"].iloc[0]), "ag": int(g["AG"].iloc[0]), "src": g["src"].iloc[0] if "src" in g else "football"})
    return out


def group(fixtures: list[tuple], names: dict) -> tuple[list[dict], dict[str, list[tuple]], list[tuple]]:
    """Ten sam mecz u kilku bukmacherów -> jeden mecz dla modelu. Zwraca (mecze, członkowie grup, nierozpoznane)."""
    members, unknown = {}, []
    for f in fixtures:
        lg, h, a = f[2], match(names.get(f[2], {}), f[4]), match(names.get(f[2], {}), f[5])
        if not h or not a or h == a:
            unknown.append((f[0], lg, f[4], f[5], [n for n, t in ((f[4], h), (f[5], a)) if not t]))
            continue
        day = pd.Timestamp(f[3]).tz_convert("Europe/London").date().isoformat()
        members.setdefault(f"{lg}|{h}|{a}|{day}", []).append(f)
    out = [{"id": k, "league": g[0][2], "start": min(f[3] for f in g).isoformat(), "home": k.split("|")[1], "away": k.split("|")[2],
            "books": [{"provider": f[0], "odds": f[6] or {}, "open": f[7] or {}} for f in g]} for k, g in members.items()]
    return out, members, unknown


def rows_to_save(members: dict[str, list[tuple]], result: dict) -> tuple[list[dict], list[dict]]:
    saves, signals = [], []
    for p in result["predictions"]:
        ids = {f[0]: f[1] for f in members[p["id"]]}
        for provider, match_id in ids.items():
            saves.append({"provider": provider, "match_id": match_id, "model": result["model"], "home": p["home"], "away": p["away"], **{f"p_{k}": v for k, v in p["p"].items()}})
        for s in p["signals"]:
            signals.append({"provider": s["provider"], "match_id": ids[s["provider"]], "model": result["model"], "type": s["type"], "pick": s["pick"], "price": s["price"],
                            "detail": json.dumps({k: v for k, v in s.items() if k not in ("type", "pick", "price", "provider")})})
    return saves, signals


def main():
    import psycopg
    dsn = os.environ["NEON_DATABASE_URL"]
    with psycopg.connect(dsn) as c:
        fixtures = c.execute(FIXTURES).fetchall()
        waiting = c.execute(OPEN).fetchall()
        tipped = c.execute(TIPPED).fetchall()
        api = [dict(zip(("source", "league", "date", "home", "away", "hg", "ag", "hs", "as", "hst", "ast"), r)) for r in c.execute(
            """SELECT source, league, match_date::text, home, away, hg, ag, hs, "as", hst, ast FROM public.football_results""").fetchall()]
    archive, unknown = merge(with_extra(load()), api)   # bez otwartego połączenia: baza może w tym czasie spać
    games, members, strangers = group(fixtures, team_names(archive))
    result = predict(games, archive)
    saves, signals = rows_to_save(members, result)
    done, tips = settle(archive, waiting), settle(archive, tipped)
    with psycopg.connect(dsn) as c, c.cursor() as cur:
        cur.execute(MOVE_TIPPED)
        if tips:
            cur.executemany(SETTLE_TIPPED, tips)
        if saves:
            cur.executemany(SAVE, saves)
        if signals:
            cur.executemany(SIGNAL, signals)
        if done:
            cur.executemany("UPDATE public.football_predictions SET hg = %(hg)s, ag = %(ag)s, settled_at = now() WHERE provider = %(provider)s AND provider_match_id = %(match_id)s AND model = %(model)s AND hg IS NULL", done)
    # Repozytorium jest publiczne: w logach liczby i nazwy do słownika, bez prognoz.
    print(f"model {VERSION}: oferty {len(fixtures)}, mecze {len(games)}, prognozy {len(result['predictions'])}, sygnały {len(signals)}, rozliczone {len(done)} z {len(waiting)}, mecze z typami {len(tips)} z {len(tipped)}")
    for s in result["skipped"]:
        print(f"::warning::pominięty {s['league']} {s['home']} - {s['away']}: {s['reason']} {', '.join(s['missing'])}")
    for provider, lg, h, a, who in strangers:
        print(f"::warning::{provider} {lg} {h} - {a}: nieznana drużyna {', '.join(who)}")
    for n in unknown:
        print(f"::warning::nieznana drużyna w wynikach API: {n}")


if __name__ == "__main__":
    main()
