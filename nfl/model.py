"""Model NFL v1: szansa na wygraną (regresja logistyczna), przewaga gospodarza i suma punktów (regresja liniowa).

python -m nfl.model  -> egzamin krok po kroku (uczenie zawsze tylko na wcześniejszych sezonach) wobec kursów zamknięcia i raport nfl/report.json.
"""
from __future__ import annotations

import io
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .features import ARCHIVE, KEEP, STATS_URL, build, load, odds

FIRST, EXAM = 2001, 2022  # wcześniejsze sezony tylko rozgrzewają oceny; EXAM: pierwszy sezon, którego nie widziało strojenie
WIN = ["pas", "rush", "pts", "field", "rest", "bye"]
TOTAL = ["s_pas", "s_rush", "s_pts", "lg", "dome"]
REPORT = Path(__file__).resolve().parent / "report.json"


def fit(d: pd.DataFrame) -> dict:
    d = d[d["margin"].notna() & (d["season"] >= FIRST)]; w = d[d["margin"] != 0]
    return {"win": make_pipeline(StandardScaler(), LogisticRegression(C=.05, max_iter=500)).fit(w[WIN], w["margin"] > 0),
            "margin": make_pipeline(StandardScaler(), Ridge(10)).fit(d[WIN], d["margin"]), "total": make_pipeline(StandardScaler(), Ridge(10)).fit(d[TOTAL], d["total"])}


def predict(m: dict, d: pd.DataFrame) -> pd.DataFrame:
    return d.assign(p_home=m["win"].predict_proba(d[WIN])[:, 1], m_margin=m["margin"].predict(d[WIN]), m_total=m["total"].predict(d[TOTAL]))


def fetch(season: int) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Terminarz z wynikami i statystyki drużyn z sezonów, których nie ma w archiwum (zwykle tylko trwający)."""
    import requests
    from standings.nfl import download
    known = pd.read_csv(ARCHIVE / "team-week.csv.gz", usecols=["game_id"])["game_id"].str[:4].astype(int).max(); new = []
    for year in range(known + 1, season + 1):
        r = requests.get(STATS_URL.format(year), timeout=60)
        if r.status_code == 404 and year == season: continue  # przed pierwszą kolejką pliku jeszcze nie ma
        r.raise_for_status(); new.append(pd.read_csv(io.StringIO(r.text))[KEEP])
    return load(download(), pd.concat(new) if new else None)


def scores(p: np.ndarray, y: np.ndarray) -> dict:
    q = np.clip(np.where(y, p, 1 - p), 1e-4, 1)
    return {"n": int(len(p)), "accuracy": round(float(((p > .5) == y).mean()), 3), "logloss": round(float(-np.log(q).mean()), 4)}


def exam(g: pd.DataFrame, t: pd.DataFrame, first: int = 2006) -> dict:
    d = build(g, t); d = d[d["margin"].notna()]
    r = pd.concat([predict(fit(d[d["season"] < s]), d[d["season"] == s]) for s in range(first, int(d["season"].max()) + 1)]).merge(odds(g), on="game_id")
    rep: dict = {"tuned_on": f"{first}-{EXAM - 1}", "last_game": str(r["day"].max().date())}
    for label, k in (("tuning", r["season"] < EXAM), ("exam", r["season"] >= EXAM)):
        e = r[k & r["market"].notna() & (r["margin"] != 0)]; y = (e["margin"] > 0).to_numpy()
        o = {"model": scores(e["p_home"].to_numpy(), y), "bookmakers": scores(e["market"].to_numpy(), y), "home_wins": round(float(y.mean()), 3),
             "margin_error": [round(float((e["margin"] - e[c]).abs().mean()), 2) for c in ("m_margin", "spread")], "total_error": [round(float((e["total"] - e[c]).abs().mean()), 2) for c in ("m_total", "line")]}
        # Zasada propozycji: model co najmniej 5 pp wyżej, kurs 1,50-3,50; stawka 1 na każdy taki typ.
        s = pd.concat([pd.DataFrame({"m": e["p_home"], "k": e["market"], "o": e["o_home"], "w": y}), pd.DataFrame({"m": 1 - e["p_home"], "k": 1 - e["market"], "o": e["o_away"], "w": ~y})]); s = s[(s["m"] - s["k"] >= .05) & s["o"].between(1.5, 3.5)]
        o["rule"] = {"n": len(s), "model": round(float(s["m"].mean()), 3), "bookmakers": round(float(s["k"].mean()), 3), "happened": round(float(s["w"].mean()), 3), "return": round(float((s["w"] * s["o"] - 1).mean()), 3)}
        rep[label] = o
    return rep


if __name__ == "__main__":
    from datetime import date
    now = date.today(); result = exam(*fetch(now.year if now.month > 8 else now.year - 1))
    REPORT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n"); print(json.dumps(result, ensure_ascii=False))
