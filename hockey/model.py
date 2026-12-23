"""Model NHL v1: szansa na wygraną (z dogrywką i karnymi) z regresji logistycznej, gole obu drużyn w 60 minutach z regresji Poissona.

python -m hockey.model  -> egzamin krok po kroku (uczenie zawsze tylko na wcześniejszych sezonach) i raport.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import poisson
from sklearn.linear_model import LogisticRegression, PoissonRegressor
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .features import build, load, odds

FIRST, EXAM = 2014, 2025  # sezony oznaczone rokiem rozpoczęcia; 2013 tylko rozgrzewa oceny
WIN = ["xg", "xg5", "goals", "elo", "goalie_h", "goalie_a", "st", "b2b_h", "b2b_a", "rest", "playoffs"]
REPORT = Path(__file__).resolve().parent / "report.json"
G = np.arange(13)


def table(d: pd.DataFrame) -> pd.DataFrame:
    return d.assign(st=d["st_h"] - d["st_a"])


def sides(d: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """Dla goli: atak własny, obrona i bramkarz rywala, własna hala, zmęczenie, poziom ligi."""
    def x(me: str, op: str, home: float) -> np.ndarray:
        return np.c_[d[f"att_{me}"], d[f"def_{op}"], d[f"gf_{me}"], d[f"ga_{op}"], d[f"goalie_{op}"], d[f"st_{me}"], d[f"b2b_{me}"], d[f"b2b_{op}"], d["playoffs"], np.log(d["lg"]), np.full(len(d), home)]
    return x("h", "a", 1.0), x("a", "h", 0.0)


def fit(d: pd.DataFrame, c: float = 0.003, alpha: float = 0.03) -> dict:
    h, a = sides(d); y = np.r_[d["reg_h"], d["reg_a"]]
    goals = make_pipeline(StandardScaler(), PoissonRegressor(alpha=alpha, max_iter=500)).fit(np.r_[h, a], y)
    win = make_pipeline(StandardScaler(), LogisticRegression(C=c, max_iter=500)).fit(d[WIN], d["won"])
    # Remisy po 60 minutach są częstsze niż w rozkładzie Poissona; poprawka z danych uczących.
    lh, la = goals.predict(h), goals.predict(a); tie = (poisson.pmf(G[:, None], lh) * poisson.pmf(G[:, None], la)).sum(0).mean()
    return {"goals": goals, "win": win, "tie": float(d["ot"].mean() / tie)}


def predict(m: dict, d: pd.DataFrame) -> pd.DataFrame:
    h, a = sides(d); lh, la = m["goals"].predict(h), m["goals"].predict(a)
    ph, pa = poisson.pmf(G[:, None], lh), poisson.pmf(G[:, None], la)  # [gole, mecz]
    joint = ph[:, None, :] * pa[None, :, :]; diag = np.eye(len(G))[:, :, None]
    t = (joint * diag).sum((0, 1)); joint = joint * (diag * m["tie"] + (1 - diag) * ((1 - t * m["tie"]) / (1 - t)))
    # Gol z dogrywki albo karnych dolicza się do sumy.
    total = np.zeros((2 * len(G) + 1, len(d)))
    for i in G:
        for j in G: total[i + j + (i == j)] += joint[i, j]
    return d.assign(p_home=m["win"].predict_proba(d[WIN])[:, 1], l_home=lh, l_away=la, p_draw60=(joint * diag).sum((0, 1)), m_total=(np.arange(len(total))[:, None] * total).sum(0),
                    **{f"over{n}5": total[n + 1:].sum(0) for n in (4, 5, 6)})


def scores(p: np.ndarray, y: np.ndarray) -> dict:
    q = np.clip(np.where(y == 1, p, 1 - p), 1e-4, 1)
    return {"n": int(len(p)), "accuracy": round(float(((p > 0.5) == (y == 1)).mean()), 3), "logloss": round(float(-np.log(q).mean()), 4)}


def walk(d: pd.DataFrame, first: int = 2017, **kw) -> pd.DataFrame:
    d = table(d); d = d[d["season"] >= FIRST]
    return pd.concat([predict(fit(d[d["season"] < s], **kw), d[d["season"] == s]) for s in range(first, int(d["season"].max()) + 1)])


def exam() -> dict:
    r = walk(build(*load())).merge(odds().drop(columns="w"), on=["day", "home", "away"], how="left")
    rep: dict = {"tuned_on": "2017/18-2024/25", "last_game": str(r["day"].max().date())}
    for label, k in (("tuning", r["season"] < EXAM), ("exam_2025_26", r["season"] == EXAM), ("exam_2026_27", r["season"] == EXAM + 1), ("exam_all", r["season"] >= EXAM)):
        d = r[k]; y = d["won"].to_numpy(); o = {"model": scores(d["p_home"].to_numpy(), y), "home_wins": round(float(y.mean()), 3), "total_error": round(float((d["total"] - d["m_total"]).abs().mean()), 3), "over55": scores(d["over55"].to_numpy(), (d["total"] > 5.5).astype(int).to_numpy())}
        e = d[d["market"].notna()]
        if len(e):
            y = e["won"].to_numpy(); o["with_odds"] = {"model": scores(e["p_home"].to_numpy(), y), "bookmakers": scores(e["market"].to_numpy(), y), "total_error": [round(float((e["total"] - e[c]).abs().mean()), 3) for c in ("m_total", "k_total")]}
            diff = (e["p_home"] - e["market"]) * 100; o["differences"] = []
            for lo, hi in ((5, 10), (10, 100)):
                for s in (1, -1):
                    j = (diff * s >= lo) & (diff * s < hi)
                    if j.sum(): o["differences"].append({"pp": f"{'+' if s > 0 else '-'}{lo}", "n": int(j.sum()), "model": round(float(e["p_home"][j].mean()), 3), "bookmakers": round(float(e["market"][j].mean()), 3), "happened": round(float(e["won"][j].mean()), 3)})
        rep[label] = o
    return rep


if __name__ == "__main__":
    result = exam()
    REPORT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n")
    print(json.dumps(result, ensure_ascii=False))
