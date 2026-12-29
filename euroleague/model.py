"""Model Euroligi v1: szansa na wygraną (z dogrywką), przewaga gospodarza i suma punktów.

Ocena ataku i obrony każdego klubu, poprawiana po każdym meczu z uwzględnieniem siły rywala i własnej hali. Uczy się na meczach od 2016/17 (archiwum) i trwającego sezonu (Wikipedia).
Nie zna kontuzji ani składu, tak jak modele NBA i NHL.

python -m euroleague.model exam  -> egzamin krok po kroku (uczenie zawsze tylko na wcześniejszych sezonach) i raport euroleague/report.json
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .archive import OUT

VERSION = "euroleague-v1"
FIRST, EXAM = 2017, 2024  # 2016/17 tylko rozgrzewa oceny; EXAM: pierwszy sezon, którego nie widziało strojenie
K = dict(k=.02, fast=.06, back=.5, home=4.0, new=-1.5)
WIN = ["net", "form", "field", "rest"]
TOTAL = ["sum", "lg", "form_sum"]
ALIAS = {"khimki-bc": "bc-khimki"}
REPORT = Path(__file__).resolve().parent / "report.json"


def load(current: list[tuple] = (), season: int | None = None) -> pd.DataFrame:
    """current: mecze trwającego sezonu (dzień, gospodarz, gość, punkty, punkty, dogrywka)."""
    d = pd.read_csv(OUT)
    if len(current): d = pd.concat([d[d["season"] != season], pd.DataFrame([dict(season=season, stage="regular", day=str(g[0]), home=g[1], away=g[2], hs=g[3], **{"as": g[4]}, ot=int(g[5])) for g in current])], ignore_index=True)
    d["home"], d["away"], d["day"] = d["home"].replace(ALIAS), d["away"].replace(ALIAS), pd.to_datetime(d["day"])
    return d.rename(columns={"as": "gs"}).sort_values(["day", "home"], kind="stable").reset_index(drop=True)


def build(d: pd.DataFrame, k: dict = K) -> pd.DataFrame:
    """Cechy tuż przed każdym meczem. Mecz bez wyniku (NaN) dostaje cechy, ale niczego nie zmienia poza dniem odpoczynku."""
    att, dfn = {}, {}; fa, fd = defaultdict(float), defaultdict(float); last: dict = {}; lg, season, out = 79.0, None, []
    for r in d.itertuples():
        if r.season != season:
            for m in (att, dfn):
                for t in m: m[t] *= 1 - k["back"]
            fa.clear(); fd.clear(); season = r.season
        h, a = r.home, r.away
        for t in (h, a):
            # Nowy klub zaczyna poniżej średniej; kluby grające dalej wracają w stronę średniej po przerwie między sezonami.
            if t not in att: att[t], dfn[t] = k["new"] / 2, k["new"] / 2
        field = 0.0 if r.stage == "final4" else 1.0; rest = [min((r.day - last[t]).days, 8) if t in last and (r.day - last[t]).days < 30 else 7 for t in (h, a)]
        eh, ea = att[h] - dfn[a], att[a] - dfn[h]; fh, fw = fa[h] - fd[a], fa[a] - fd[h]
        out.append(dict(net=eh - ea, form=fh - fw, field=field, rest=float((rest[0] <= 2) * -1 + (rest[1] <= 2)), sum=eh + ea, form_sum=fh + fw, lg=lg))
        last[h] = last[a] = r.day
        if pd.isna(r.hs) or pd.isna(r.gs): continue
        x, y = float(r.hs), float(r.gs)
        if r.ot: low = min(x, y) - 8; x, y = (low + 1.5, low) if x > y else (low, low + 1.5)  # po dogrywce: prawie remis i bez dodatkowych pięciu minut
        for me, op, p, e, f, side in ((h, a, x, eh, fh, field * k["home"] / 2), (a, h, y, ea, fw, -field * k["home"] / 2)):
            err = float(np.clip(p - lg - side - e, -28, 28)); att[me] += k["k"] * err; dfn[op] -= k["k"] * err; q = err - f; fa[me] += k["fast"] * q; fd[op] -= k["fast"] * q
        lg += .004 * ((x + y) / 2 - lg)
    return pd.concat([d.reset_index(drop=True), pd.DataFrame(out)], axis=1).assign(margin=(d["hs"] - d["gs"]).to_numpy(), total=(d["hs"] + d["gs"]).to_numpy())


def fit(d: pd.DataFrame) -> dict:
    d = d[d["margin"].notna() & (d["season"] >= FIRST)]
    return {"win": make_pipeline(StandardScaler(), LogisticRegression(C=.05, max_iter=500)).fit(d[WIN], d["margin"] > 0), "margin": make_pipeline(StandardScaler(), Ridge(10)).fit(d[WIN], d["margin"]), "total": make_pipeline(StandardScaler(), Ridge(10)).fit(d[TOTAL], d["total"])}


def predict(m: dict, d: pd.DataFrame) -> pd.DataFrame:
    return d.assign(p_home=m["win"].predict_proba(d[WIN])[:, 1], m_margin=m["margin"].predict(d[WIN]), m_total=m["total"].predict(d[TOTAL]))


def walk(d: pd.DataFrame, first: int, last: int) -> pd.DataFrame:
    return pd.concat([predict(fit(d[d["season"] < s]), d[(d["season"] == s) & d["margin"].notna()]) for s in range(first, last + 1)])


def scores(p: np.ndarray, y: np.ndarray) -> dict:
    q = np.clip(np.where(y, p, 1 - p), 1e-4, 1)
    return {"n": int(len(p)), "accuracy": round(float(((p > .5) == y).mean()), 3), "logloss": round(float(-np.log(q).mean()), 4)}


def exam(d: pd.DataFrame) -> dict:
    d = build(d); r = walk(d, 2018, int(d["season"].max())); out: dict = {"tuned_on": f"2018/19-{EXAM - 1}/{str(EXAM)[2:]}", "last_game": str(r["day"].max().date())}
    for label, k in (("tuning", r["season"] < EXAM), ("exam", r["season"] >= EXAM)):
        e = r[k]; y = (e["margin"] > 0).to_numpy(); p = e["p_home"].to_numpy(); fav, hit = np.maximum(p, 1 - p), (p > .5) == y
        out[label] = {"model": scores(p, y), "home_wins": round(float(y.mean()), 3), "home_logloss": scores(np.full(len(y), float(y.mean())), y)["logloss"], "margin_error": round(float((e["margin"] - e["m_margin"]).abs().mean()), 2), "total_error": round(float((e["total"] - e["m_total"]).abs().mean()), 2),
                      "calibration": [{"said": round(float(fav[j].mean()), 3), "happened": round(float(hit[j].mean()), 3), "n": int(j.sum())} for a, b in ((.5, .55), (.55, .6), (.6, .65), (.65, .7), (.7, .75), (.75, .8), (.8, 1.01)) if (j := (fav >= a) & (fav < b)).any()]}
    return out


def current() -> tuple[list[tuple], int]:
    """Mecze trwającego sezonu z Wikipedii."""
    from datetime import datetime, timezone

    from standings.build import season_start
    from .archive import STAGES, season
    y = season_start(datetime.now(timezone.utc).date()); rows = season(y, STAGES); return [(r["day"], r["home"], r["away"], r["hs"], r["as"], r["ot"]) for r in rows], y


if __name__ == "__main__":
    if sys.argv[1:2] != ["exam"]: sys.exit("użycie: python -m euroleague.model exam [offline]")
    result = exam(load() if "offline" in sys.argv else load(*current())); REPORT.write_text(json.dumps(result, indent=1) + "\n"); print(json.dumps(result))
