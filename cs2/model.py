"""Model Counter-Strike v1: szansa drużyny na wygranie meczu. Dane: public.cs2_matches (PandaScore, za pisemną zgodą), od premiery CS2.

Każda drużyna ma ocenę siły i jej niepewność (jak w systemie Glicko), liczone mapa po mapie. Po dłuższej przerwie niepewność rośnie, nowa drużyna zaczyna z poziomu rozgrywek, w których debiutuje.
Regresja logistyczna zamienia różnicę ocen na szansę, osobno dla meczów do jednej, dwóch i trzech wygranych map. Składu drużyn model nie zna.
Repozytorium jest publiczne: dane meczów i predykcje są tylko w bazie, w raporcie i w logach wyłącznie liczby zbiorcze.

python -m cs2.model        -> predykcje na nadchodzące mecze (zapis do public.cs2_predictions)
python -m cs2.model exam   -> egzamin: uczenie zawsze tylko na wcześniejszych meczach
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression

VERSION = "cs2-v1"
TIER = {"s": 1.0, "a": .8, "b": .6, "c": .2, "d": 0.0}
# Dobrane na meczach 07.2024-12.2025; egzamin na 2026.
K = dict(tier=2.0, v0=1.5, q=.002, vmin=.04)
DAY = 86400.0
TRAIN_DAYS, WARM_DAYS = 540, 60
REPORT = Path(__file__).resolve().parent / "report.json"
COLS = ["id", "ts", "bo", "home", "away", "hm", "am", "won", "tier"]
LOAD = """SELECT id, extract(epoch from start_at)::float8, coalesce(best_of, 3), home_id, away_id, coalesce(home_maps, -1), coalesce(away_maps, -1), (winner_id = home_id)::int, tier
  FROM public.cs2_matches WHERE (status = 'finished' AND NOT forfeit AND winner_id IN (home_id, away_id)) ORDER BY start_at, id"""
NEXT = """SELECT id, extract(epoch from start_at)::float8, coalesce(best_of, 3), home_id, away_id, -1, -1, NULL::int, tier FROM public.cs2_matches
  WHERE status = 'not_started' AND start_at > now() AND start_at < now() + interval '8 days' ORDER BY start_at, id"""
SAVE = """INSERT INTO public.cs2_predictions AS p (match_id, model, start_at, p_home, games_home, games_away, first)
  SELECT x.match_id, x.model, m.start_at, x.p_home, x.games_home, x.games_away, jsonb_build_object('p_home', x.p_home)
  FROM jsonb_to_recordset(%s::jsonb) AS x(match_id bigint, model text, p_home real, games_home int, games_away int) JOIN public.cs2_matches m ON m.id = x.match_id WHERE m.start_at > now()
  ON CONFLICT (match_id, model) DO UPDATE SET start_at = excluded.start_at, p_home = excluded.p_home, games_home = excluded.games_home, games_away = excluded.games_away, predicted_at = now() WHERE p.start_at > now()"""
MIN_GAMES = 10  # mniej meczów w historii = brak predykcji


def frame(rows: list[tuple]) -> pd.DataFrame:
    d = pd.DataFrame(rows, columns=COLS)
    return d.assign(level=d["tier"].map(TIER).fillna(0.0)).sort_values(["ts", "id"], kind="stable").reset_index(drop=True)


def ratings(d: pd.DataFrame, k: dict = K) -> pd.DataFrame:
    """Oceny obu drużyn tuż przed każdym meczem. Mecze bez wyniku nie zmieniają ocen."""
    mu: dict = {}; var: dict = {}; last: dict = {}; n: dict = {}; out = np.empty((len(d), 4))
    for i, (ts, h, a, hm, am, w, bo, t) in enumerate(zip(d["ts"] / DAY, d["home"], d["away"], d["hm"], d["am"], d["won"], d["bo"], d["level"])):
        for x in (h, a):
            if x not in mu: mu[x], var[x], last[x], n[x] = k["tier"] * t, k["v0"], ts, 0
        vh, va = (min(var[x] + k["q"] * max(ts - last[x], 0), k["v0"]) for x in (h, a))
        out[i] = mu[h] - mu[a], vh + va, n[h], n[a]
        if w is None or w != w: continue
        p = 1 / (1 + np.exp(-(mu[h] - mu[a]) / np.sqrt(1 + .3 * (vh + va))))
        maps, share = (hm + am, hm / (hm + am)) if bo != 1 and hm >= 0 and am >= 0 and 0 < hm + am <= 5 else (1, w)
        for x, v, sign in ((h, vh, 1), (a, va, -1)):
            nv = 1 / (1 / v + maps * p * (1 - p)); mu[x] += sign * nv * maps * (share - p); var[x] = max(nv, k["vmin"]); last[x] = ts; n[x] += 1
    return d.assign(diff=out[:, 0], var=out[:, 1], nh=out[:, 2], na=out[:, 3])


def features(d: pd.DataFrame) -> np.ndarray:
    z = (d["diff"] / np.sqrt(1 + .3 * d["var"])).to_numpy()
    return np.c_[z, z * (d["bo"] >= 3), z * (d["bo"] == 5), np.log1p(d["nh"].clip(upper=30)) - np.log1p(d["na"].clip(upper=30)), z * d["level"], z * d["var"] / (1 + d["var"])]


def fit(d: pd.DataFrame, until: float) -> LogisticRegression:
    t = d[(d["ts"] < until) & (d["ts"] > until - TRAIN_DAYS * DAY) & (d["ts"] > d["ts"].min() + WARM_DAYS * DAY) & d["won"].notna()]; x, y = features(t), t["won"].astype(int).to_numpy()
    # Każdy mecz liczony z obu stron: kolejność drużyn w terminarzu nie ma znaczenia dla predykcji.
    return LogisticRegression(C=1, fit_intercept=False, max_iter=300).fit(np.r_[x, -x], np.r_[y, 1 - y])


def predict(done: list[tuple], upcoming: list[tuple], now: float) -> list[dict]:
    if not upcoming: return []
    d = ratings(frame([*done, *upcoming])); p = d[d["id"].isin({r[0] for r in upcoming})].copy()
    p["p"] = fit(d, now).predict_proba(features(p))[:, 1]; p = p[(p["nh"] >= MIN_GAMES) & (p["na"] >= MIN_GAMES) & p["bo"].isin([1, 3, 5])]
    return [dict(match_id=int(r.id), model=VERSION, p_home=round(float(r.p), 4), games_home=int(r.nh), games_away=int(r.na)) for r in p.itertuples()]


def scores(p: np.ndarray, y: np.ndarray) -> dict:
    q = np.clip(np.where(y == 1, p, 1 - p), 1e-4, 1)
    return {"n": int(len(p)), "accuracy": round(float(((p > .5) == (y == 1)).mean()), 3), "logloss": round(float(-np.log(q).mean()), 4)}


def exam(rows: list[tuple], since: str = "2026-01-01", step: int = 90) -> dict:
    d = ratings(frame(rows)); lo, hi, parts = pd.Timestamp(since).timestamp(), d["ts"].max() + 1, []
    while lo < hi:
        e = d[(d["ts"] >= lo) & (d["ts"] < lo + step * DAY)]
        if len(e): parts.append(e.assign(p=fit(d, lo).predict_proba(features(e))[:, 1]))
        lo += step * DAY
    r = pd.concat(parts); r = r[(r["nh"] >= MIN_GAMES) & (r["na"] >= MIN_GAMES)]; y = r["won"].astype(int).to_numpy(); fav = np.maximum(r["p"], 1 - r["p"]); hit = (r["p"] > .5) == (y == 1)
    return {"tuned_on": "2024-07 - 2025-12", "exam_since": since, "all": scores(r["p"].to_numpy(), y), "coin": .6931,
            "tiers": {t: scores(r["p"].to_numpy()[k], y[k]) for t in "sabcd" if (k := (r["tier"] == t).to_numpy()).any()},
            "calibration": [{"said": round(float(fav[k].mean()), 3), "happened": round(float(hit[k].mean()), 3), "n": int(k.sum())} for a, b in zip((.5, .55, .6, .65, .7, .75, .8, .9), (.55, .6, .65, .7, .75, .8, .9, 1.01)) if (k := (fav >= a) & (fav < b)).any()]}


def main() -> None:
    import time

    import psycopg
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c:
        done = c.execute(LOAD).fetchall()
        if sys.argv[1:] == ["exam"]: print(json.dumps(exam(done))); return
        soon = c.execute(NEXT).fetchall(); save = predict(done, soon, time.time())
        n = c.execute(SAVE, (json.dumps(save, allow_nan=False),)).rowcount
        settled = c.execute("UPDATE public.cs2_predictions p SET home_won = (m.winner_id = m.home_id) FROM public.cs2_matches m WHERE m.id = p.match_id AND p.home_won IS NULL AND m.status = 'finished' AND NOT m.forfeit AND m.winner_id IN (m.home_id, m.away_id)").rowcount
    print(f"cs2 {VERSION}: uczenie na {len(done)}, nadchodzące {len(soon)}, zapisane {n}, rozliczone {settled}")


if __name__ == "__main__":
    main()
