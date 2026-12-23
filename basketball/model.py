"""Model NBA v1: przewaga gospodarza i suma punktów z regresji grzbietowej; szanse z rozkładu normalnego.

python -m basketball.model  -> egzamin krok po kroku (model uczony zawsze tylko na wcześniejszych sezonach) i raport.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import norm
from sklearn.linear_model import RidgeCV
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .features import attach_odds, build, load

FIRST = 2016  # pierwszy sezon archiwum tylko rozgrzewa oceny
MARGIN = ["net", "elo", "b2b", "rest", "playoffs", "hca", "value", "plus", "missing"]
TOTAL = ["base", "ods", "pace", "miss_sum", "playoffs", "b2b_h", "b2b_a", "games"]
REPORT = Path(__file__).resolve().parent / "report.json"
MARKET_SD = 12.3  # rozrzut wyniku wokół handicapu bukmacherów


def table(g: pd.DataFrame) -> pd.DataFrame:
    g = g.assign(margin=g["hs"] - g["as_"], points=g["hs"] + g["as_"], b2b=g["b2b_a"] - g["b2b_h"], base=2 * g["lg"] * g["pace"] / 100,
                 ods=(g["off_h"] + g["off_a"] + g["def_h"] + g["def_a"]) * g["pace"] / 100)
    # Średnia przewaga gospodarzy z wcześniejszych meczów (przesunięcie o jeden mecz = bez podglądu).
    return g.assign(hca=g["margin"].shift(1).ewm(halflife=700).mean().fillna(2.5))


def fit(d: pd.DataFrame) -> dict:
    out = {}
    for name, cols, y in (("margin", MARGIN, "margin"), ("total", TOTAL, "points")):
        m = make_pipeline(StandardScaler(), RidgeCV(np.logspace(-1, 4, 15))).fit(d[cols], d[y])
        out[name] = (m, float((d[y] - m.predict(d[cols])).std()), cols)
    return out


def predict(model: dict, d: pd.DataFrame) -> pd.DataFrame:
    (mm, ms, mc), (tm, ts, tc) = model["margin"], model["total"]
    margin, total = mm.predict(d[mc]), tm.predict(d[tc])
    return d.assign(m_margin=margin, m_total=total, sd_margin=ms, sd_total=ts, p_home=norm.cdf(margin / ms))


def scores(p: np.ndarray, won: np.ndarray) -> dict:
    q = np.clip(np.where(won, p, 1 - p), 1e-4, 1)
    return {"n": int(len(p)), "accuracy": round(float(((p > 0.5) == won).mean()), 3), "logloss": round(float(-np.log(q).mean()), 4)}


def exam() -> dict:
    players, teams, odds = load()
    g = table(attach_odds(build(players, teams), odds)); g = g[g["season"] >= FIRST]
    done = pd.concat([predict(fit(g[g["season"] < s]), g[g["season"] == s]) for s in range(2019, int(g["season"].max()) + 1)])
    done["k_home"] = norm.cdf(done["line"] / MARKET_SD)
    rep: dict = {"tuned_on": "2018/19-2023/24", "last_game": str(done["date"].max())}
    for label, k in (("tuning", done["season"] <= 2024), ("exam_2024_26", done["season"].isin([2025, 2026])), ("current", done["season"] == 2027)):
        d = done[k]; o = d[d["line"].notna()]; won = lambda x: (x["margin"] > 0).to_numpy()
        r = {"model": scores(d["p_home"].to_numpy(), won(d)), "home_wins": round(float(won(d).mean()), 3)}
        if len(o):
            r["bookmakers"] = scores(o["k_home"].to_numpy(), won(o))
            r["margin_error"] = [round(float((o["margin"] - o[c]).abs().mean()), 2) for c in ("m_margin", "line")]
            r["total_error"] = [round(float((o["points"] - o[c]).abs().mean()), 2) for c in ("m_total", "total")]
            diff = (o["p_home"] - o["k_home"]) * 100; r["differences"] = []
            for lo, hi in ((5, 10), (10, 15), (15, 100)):
                for sign in (1, -1):
                    j = (diff * sign >= lo) & (diff * sign < hi)
                    r["differences"].append({"pp": f"{'+' if sign > 0 else '-'}{lo}", "n": int(j.sum()), "model": round(float(o["p_home"][j].mean()), 3),
                                             "bookmakers": round(float(o["k_home"][j].mean()), 3), "happened": round(float((o["margin"] > 0)[j].mean()), 3)})
        rep[label] = r
    return rep


if __name__ == "__main__":
    result = exam()
    REPORT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n")
    print(json.dumps({k: v for k, v in result.items()}, ensure_ascii=False))
