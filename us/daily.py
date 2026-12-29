"""Suche predykcje NBA i NHL na nadchodzące mecze (właściciel, 27.12.2026, 14:29): sama siła drużyn, bez wiedzy o kontuzjach i bramkarzach.

O kontuzjach dowiadujemy się z newsów; dzięki suchej predykcji widać, o ile bukmacherzy zmienili kursy po takiej wiadomości.
Uczenie na tych samych suchych cechach (features.build(dry=True)), zawsze na wszystkich zakończonych meczach. Egzamin: python -m us.daily exam.
NFL (29.12.2026): model nfl/model.py. Zna tylko spodziewanego rozgrywającego z terminarza nflverse, innych kontuzji nie.
Euroliga (30.12.2026): model euroleague/model.py, też suchy; wyniki trwającego sezonu z Wikipedii.
Zapis: public.us_predictions; po rozpoczęciu meczu predykcja się nie zmienia. Repozytorium jest publiczne: w logach są tylko liczby.
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd

VERSION = "dry-v1"
ET = "America/New_York"
FIXTURES = """SELECT home, away, min(start_at) FROM public.{0}_matches WHERE start_at > now() - interval '3 days'
  AND provider IN (SELECT provider FROM public.bookmakers WHERE country = 'pl' AND active) GROUP BY home, away, (start_at AT TIME ZONE 'America/New_York')::date"""
SAVE = """INSERT INTO public.us_predictions AS p (sport, model, home, away, game_day, start_at, p_home, p_home60, p_draw60, margin, total, first)
  SELECT x.sport, x.model, x.home, x.away, x.game_day, x.start_at, x.p_home, x.p_home60, x.p_draw60, x.margin, x.total, jsonb_build_object('p_home', x.p_home, 'margin', x.margin, 'total', x.total)
  FROM jsonb_to_recordset(%s::jsonb) AS x(sport text, model text, home text, away text, game_day date, start_at timestamptz, p_home real, p_home60 real, p_draw60 real, margin real, total real) WHERE x.start_at > now()
  ON CONFLICT (sport, model, home, away, game_day) DO UPDATE SET start_at = excluded.start_at, p_home = excluded.p_home, p_home60 = excluded.p_home60, p_draw60 = excluded.p_draw60, margin = excluded.margin, total = excluded.total, predicted_at = now()
  WHERE p.start_at > now()"""
SETTLE = """UPDATE public.us_predictions p SET home_score = x.hs, away_score = x.as_ FROM jsonb_to_recordset(%s::jsonb) AS x(sport text, home text, away text, game_day date, hs int, as_ int)
  WHERE p.sport = x.sport AND p.home = x.home AND p.away = x.away AND p.game_day = x.game_day AND p.home_score IS NULL"""


def upcoming(rows: list[tuple]) -> pd.DataFrame:
    """Mecze z oferty: dzień według czasu wschodniego USA, w kolejności rozpoczęcia."""
    d = pd.DataFrame(rows, columns=["home", "away", "start"]); d["start"] = pd.to_datetime(d["start"], utc=True)
    d["local"] = d["start"].dt.tz_convert(ET).dt.tz_localize(None); d["day"] = d["local"].dt.normalize()
    return d.sort_values(["start", "home"]).reset_index(drop=True)


def fresh(f: pd.DataFrame, played: set) -> pd.DataFrame:
    """Bez meczów, które są już w archiwum. Rozpoczęte, ale jeszcze nieobecne w archiwum zostają: liczy się po nich zmęczenie."""
    return f[[(r.day, r.home, r.away) not in played for r in f.itertuples()]].reset_index(drop=True)


def nba(rows: list[tuple]) -> tuple[pd.DataFrame, pd.DataFrame]:
    from basketball.features import ARCHIVE, build, load
    from basketball.form import codes
    from basketball.model import FIRST, fit, predict, table
    team_of = codes(ARCHIVE); ids = {v: k for k, v in team_of.items()}
    players, teams, _ = load()
    known = {i for i in team_of}
    done = teams[(teams["home"] == 1) & (teams["season"] == teams["season"].max()) & teams["teamId"].isin(known) & teams["opponentTeamId"].isin(known)].drop_duplicates("gameId")
    results = pd.DataFrame({"sport": "nba", "home": done["teamId"].map(team_of), "away": done["opponentTeamId"].map(team_of), "day": done["gameDate"].dt.normalize(), "hs": done["teamScore"], "as_": done["opponentScore"]})
    f = fresh(upcoming(rows), set(zip(results["day"], results["home"], results["away"]))); f = f[f["home"].isin(ids) & f["away"].isin(ids)].reset_index(drop=True)
    fx = pd.DataFrame({"gameId": [f"f{i}" for i in f.index], "gameDate": f["local"], "teamId": f["home"].map(ids), "teamId_a": f["away"].map(ids), "season": teams["season"].max(), "gameType": "Regular Season"})
    g = build(players, teams, dry=True, fixtures=fx); new = g["gameId"].astype(str).str.startswith("f")
    g = g[["gameId"]].join(table(g.assign(hs=g["hs"].astype(float), as_=g["as_"].astype(float))).drop(columns="gameId")); g["hca"] = g["hca"].ffill()
    p = predict(fit(g[~new & (g["season"] >= FIRST)]), g[new]).reset_index(drop=True)
    return f.assign(sport="nba", p_home=p["p_home"], p_home60=np.nan, p_draw60=np.nan, margin=p["m_margin"], total=p["m_total"]), results


def nhl(rows: list[tuple]) -> tuple[pd.DataFrame, pd.DataFrame]:
    from hockey.features import build, load
    from hockey.model import FIRST, G, fit, predict, table
    from scipy.stats import poisson
    games, goalies = load(); now = games[games["season"] == games["season"].max()]; edge = now["goalsFor"] - now["goalsFor_a"]
    # Karne: gol dla zwycięzcy, tak jak liczą bukmacherzy.
    results = pd.DataFrame({"sport": "nhl", "home": now["team"], "away": now["team_a"], "day": now["day"], "hs": now["goalsFor"] + ((edge == 0) & (now["won"] == 1)), "as_": now["goalsFor_a"] + ((edge == 0) & (now["won"] == 0))})
    f = fresh(upcoming(rows), set(zip(results["day"], results["home"], results["away"]))); f = f[f["home"].isin(set(games["team"])) & f["away"].isin(set(games["team"]))].reset_index(drop=True)
    fx = pd.DataFrame({"gameId": [f"f{i:08d}" for i in f.index], "day": f["day"], "team": f["home"], "team_a": f["away"], "season": games["season"].max()})
    d = table(build(games, goalies, dry=True, fixtures=fx)); new = d["gameId"].astype(str).str.startswith("f")
    d["playoffs"] = d["playoffs"].where(~new, 0.0); train = d[~new & (d["season"] >= FIRST)].copy()
    for c in ("reg_h", "reg_a", "won", "ot", "total"): train[c] = train[c].astype(float)
    p = predict(fit(train), d[new]).reset_index(drop=True)
    i, j = np.indices((len(G), len(G))); joint = poisson.pmf(G[:, None], p["l_home"].to_numpy())[:, None, :] * poisson.pmf(G[:, None], p["l_away"].to_numpy())[None]
    h, a = joint[i > j].sum(0), joint[i < j].sum(0); home60 = (1 - p["p_draw60"]) * h / (h + a)
    return f.assign(sport="nhl", p_home=p["p_home"], p_home60=home60, p_draw60=p["p_draw60"], margin=p["l_home"] - p["l_away"], total=p["m_total"]), results


def nfl(rows: list[tuple]) -> tuple[pd.DataFrame, pd.DataFrame]:
    from nfl.features import build
    from nfl.model import fetch, fit, predict
    now = pd.Timestamp.now(tz=ET); g, stats = fetch(now.year if now.month > 8 else now.year - 1); return nfl_from(rows, build(g, stats), fit, predict)


def nfl_from(rows, d, fit, predict) -> tuple[pd.DataFrame, pd.DataFrame]:
    done = d[d["margin"].notna() & (d["season"] == d["season"].max())]
    results = pd.DataFrame({"sport": "nfl", "home": done["home"], "away": done["away"], "day": done["day"], "hs": (done["total"] + done["margin"]) / 2, "as_": (done["total"] - done["margin"]) / 2})
    f = fresh(upcoming(rows), set(zip(results["day"], results["home"], results["away"])))
    p = predict(fit(d), d[d["margin"].isna()])[["home", "away", "day", "p_home", "m_margin", "m_total"]]
    f = f.merge(p, on=["home", "away", "day"])  # mecz z oferty musi mieć tę samą datę w terminarzu ligi
    return f.assign(sport="nfl", model="nfl-v1", p_home60=np.nan, p_draw60=np.nan, margin=f["m_margin"], total=f["m_total"]), results


def euroleague(rows: list[tuple]) -> tuple[pd.DataFrame, pd.DataFrame]:
    from euroleague.model import current
    games, season = current()
    if not games and pd.Timestamp.now(tz=ET).month not in (9, 10): raise RuntimeError("Wikipedia nie dała wyników trwającego sezonu")
    return euroleague_from(rows, games, season)


def euroleague_from(rows, games: list[tuple], season: int) -> tuple[pd.DataFrame, pd.DataFrame]:
    from euroleague.model import build, fit, load, predict
    d = load(games, season); now = d[d["season"] == season]
    results = pd.DataFrame({"sport": "euroleague", "home": now["home"], "away": now["away"], "day": now["day"], "hs": now["hs"], "as_": now["gs"]})
    f = fresh(upcoming(rows), set(zip(results["day"], results["home"], results["away"])))
    # Turniej finałowy (druga połowa maja) jest na neutralnym parkiecie.
    fx = pd.DataFrame({"season": season, "stage": np.where((f["day"].dt.month == 5) & (f["day"].dt.day >= 15), "final4", "regular"), "day": f["day"], "home": f["home"], "away": f["away"], "hs": np.nan, "gs": np.nan, "ot": 0, "fx": f.index})
    g = build(pd.concat([d, fx], ignore_index=True).sort_values(["day", "home"], kind="stable").reset_index(drop=True))
    p = predict(fit(g), g[g["fx"].notna()]).set_index("fx").sort_index() if len(f) else pd.DataFrame(columns=["p_home", "m_margin", "m_total"])
    return f.assign(sport="euroleague", model="euroleague-v1", p_home=p["p_home"].to_numpy(), p_home60=np.nan, p_draw60=np.nan, margin=p["m_margin"].to_numpy(), total=p["m_total"].to_numpy()), results


def records(p: pd.DataFrame) -> list[dict]:
    num = lambda v, d: None if pd.isna(v) else round(float(v), d)
    return [dict(sport=r.sport, model=getattr(r, "model", VERSION), home=r.home, away=r.away, game_day=r.day.date().isoformat(), start_at=r.start.isoformat(), p_home=num(r.p_home, 4), p_home60=num(r.p_home60, 4), p_draw60=num(r.p_draw60, 4), margin=num(r.margin, 2), total=num(r.total, 2)) for r in p.itertuples()]


def exam() -> dict:
    """Strata względem modeli znających skład i bramkarza; uczenie zawsze tylko na wcześniejszych sezonach."""
    from basketball import features as bf, model as bm
    from hockey import features as hf, model as hm
    P, T, O = bf.load(); M, G = hf.load(); out: dict = {}
    for name, dry in (("dry", True), ("lineups", False)):
        g = bm.table(bf.attach_odds(bf.build(P, T, dry=dry), O)); g = g[g["season"] >= bm.FIRST]
        d = pd.concat([bm.predict(bm.fit(g[g["season"] < s]), g[g["season"] == s]) for s in (2025, 2026, 2027)])
        out["nba_" + name] = {k: bm.scores(d["p_home"][j].to_numpy(), (d["margin"][j] > 0).to_numpy()) for k, j in (("2024_26", d["season"] < 2027), ("current", d["season"] == 2027))}
        r = hm.walk(hf.build(M, G, dry=dry), first=2025)
        out["nhl_" + name] = {k: hm.scores(r["p_home"][j].to_numpy(), r["won"][j].to_numpy()) for k, j in (("2025_26", r["season"] == 2025), ("current", r["season"] == 2026))}
    return out


def main() -> None:
    import psycopg
    dsn = os.environ["NEON_DATABASE_URL"]; leagues, failed = {"nba": nba, "nhl": nhl, "nfl": nfl, "euroleague": euroleague}, []
    with psycopg.connect(dsn, connect_timeout=30) as c: rows = {k: c.execute(FIXTURES.format(k)).fetchall() for k in leagues}
    for name, run in leagues.items():
        try:
            p, results = run(rows[name]) if rows[name] else (None, None)
            if p is None: print(f"{name}: brak meczów w ofercie"); continue
            if not len(results): results = pd.DataFrame({"sport": [], "home": [], "away": [], "day": pd.to_datetime([]), "hs": [], "as_": []})
            save = records(p); done = [dict(sport=name, home=r.home, away=r.away, game_day=r.day.date().isoformat(), hs=int(r.hs), as_=int(r.as_)) for r in results[results["day"] >= results["day"].max() - pd.Timedelta(days=21)].itertuples()]
            with psycopg.connect(dsn, connect_timeout=30) as c, c.cursor() as cur:
                cur.execute(SAVE, (json.dumps(save, allow_nan=False),)); n = cur.rowcount; cur.execute(SETTLE, (json.dumps(done),))
                print(f"{name} {save[0]['model'] if save else VERSION}: mecze {len(rows[name])}, do policzenia {len(save)}, zapisane {n}, rozliczone {cur.rowcount}, archiwum do {results['day'].max():%Y-%m-%d}" if len(results) else f"{name}: zapisane {n}, sezon bez wyników")
        except Exception as e:  # jedna liga nie zatrzymuje drugiej
            failed.append(name); print(f"::error::{name}: {type(e).__name__}: {e}")
    if failed: sys.exit(1)


if __name__ == "__main__":
    print(json.dumps(exam())) if sys.argv[1:] == ["exam"] else main()
