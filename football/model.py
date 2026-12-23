"""Model piłkarski v1: dobór wariantu (walk-forward) i jednorazowy egzamin na odłożonych meczach.

python -m football.model cv      # sezony 2021/22-2024/25, wybór wariantu
python -m football.model exam    # trening do 30.06.2025, ocena od 01.07.2025 (uruchamiać raz na wersję)
"""
from __future__ import annotations

import json
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from football.data import ROOT, fair, features, load, targets

HOLDOUT = "2025-07-01"
START = "2016-07-01"
CORE = ["g_h", "g_a", "sot_h", "sot_a", "sh_h", "sh_a", "p_h", "p_d", "p_a", "p_o25", "p_btts", "rest_h", "rest_a", "n_h", "n_a", "month"]
# Wybrane w `cv` (patrz football/README.md).
CHOSEN = {"1x2": "logit_form", "o25": "blend_form", "btts": "blend_form"}


def gbm(seed=0):
    return HistGradientBoostingClassifier(max_iter=220, learning_rate=0.03, max_leaf_nodes=8, min_samples_leaf=250, l2_regularization=10, random_state=seed)


def logit():
    return make_pipeline(SimpleImputer(strategy="median"), StandardScaler(), LogisticRegression(C=0.02, max_iter=3000))


def fit_predict(kind, X, y, tr, te):
    cols = CORE if kind.endswith("core") else list(X.columns)
    Z, ps = X[cols], []
    if not kind.startswith("logit"):
        ps.append(gbm().fit(Z[tr], y[tr]).predict_proba(Z[te]))
    if not kind.startswith("gbm"):
        ps.append(logit().fit(Z[tr], y[tr]).predict_proba(Z[te]))
    return np.mean(ps, 0)


def logloss(p, y):
    return -np.log(np.clip(p[np.arange(len(y)), y], 1e-9, 1))


def market(d):
    out = {}
    for tag in ("Avg", "AvgC"):
        o = fair(d, [tag + ">2.5", tag + "<2.5"])
        out[tag] = {"1x2": fair(d, [tag + s for s in "HDA"]), "o25": o[:, ::-1]}
    return out


def cv():
    d = load(); X, _, ready = features(d); Y = targets(d); date = d["date"]
    base_ok = ready & (date >= START).values
    folds = [(f"{y}-07-01", f"{y + 1}-07-01") for y in range(2021, 2025)]
    for t, y in Y.items():
        print(f"== {t}")
        for kind in ("logit_core", "gbm_core", "blend_core", "logit_form", "gbm_form", "blend_form"):
            r = []
            for a, b in folds:
                tr = base_ok & (date < a).values; te = base_ok & ((date >= a) & (date < b)).values
                r.append(logloss(fit_predict(kind, X, y, tr, te), y[te]).mean())
            print(f"  {kind:11s} {np.mean(r):.5f}  " + " ".join(f"{v:.4f}" for v in r))


def ci(x):
    return [round(float(100 * np.mean(x)), 1), round(float(196 * np.std(x) / np.sqrt(max(len(x), 1))), 1)]


def exam():
    d = load(); X, _, ready = features(d); Y = targets(d); date = d["date"]
    tr = ready & ((date >= START) & (date < HOLDOUT)).values; te = ready & (date >= HOLDOUT).values
    e, mk = d[te].reset_index(drop=True), None
    mk = market(e); P, rep = {}, {"train": int(tr.sum()), "test": int(te.sum()), "from": str(e.date.min().date()), "to": str(e.date.max().date())}
    for t, y in Y.items():
        p = P[t] = fit_predict(CHOSEN[t], X, y, tr, te); yt = y[te]
        base = np.tile(np.bincount(y[tr]) / tr.sum(), (len(yt), 1))
        r = {"logloss": {"base": logloss(base, yt).mean(), "model": logloss(p, yt).mean()}, "accuracy": {"base": (base.argmax(1) == yt).mean(), "model": (p.argmax(1) == yt).mean()}}
        if t in mk["Avg"]:
            for tag in ("Avg", "AvgC"):
                m = mk[tag][t]; ok = np.isfinite(m).all(1)
                r["logloss"][tag] = logloss(m[ok], yt[ok]).mean(); r["accuracy"][tag] = (m[ok].argmax(1) == yt[ok]).mean(); r["logloss"][f"model_on_{tag}_rows"] = logloss(p[ok], yt[ok]).mean()
        r["confidence"] = {str(c): [int((p.max(1) >= c).sum()), *ci((p.argmax(1) == yt)[p.max(1) >= c])] for c in (0.5, 0.55, 0.6, 0.65, 0.7, 0.8) if (p.max(1) >= c).sum() >= 30}
        bins = np.digitize(p, np.arange(0.1, 1, 0.1)); hit = np.eye(p.shape[1])[yt]
        r["calibration"] = {f"{b * 10}-{b * 10 + 10}%": [int((bins == b).sum()), round(100 * float(p[bins == b].mean()), 1), round(100 * float(hit[bins == b].mean()), 1)] for b in range(10) if (bins == b).sum() >= 100}
        rep[t] = json.loads(json.dumps(r, default=float), parse_float=lambda v: round(float(v), 4))
    rep["signals"] = signals(e, P, mk, {t: y[te] for t, y in Y.items()})
    out = ROOT / "football" / "exam_v1.json"
    out.write_text(json.dumps(rep, ensure_ascii=False, indent=1, default=float)); print(out.read_text())


def signals(e, P, mk, Y):
    """Sygnały po porównaniu z kursami. CLV: kurs z chwili typu kontra kurs zamknięcia bez marży."""
    p, y = P["1x2"], Y["1x2"]; c, cl = mk["Avg"]["1x2"], mk["AvgC"]["1x2"]
    odd = {t: e[[t + s for s in "HDA"]].values for t in ("Avg", "Max", "AvgC", "MaxC")}
    ok = np.isfinite(c).all(1) & np.isfinite(cl).all(1) & np.isfinite(odd["Max"]).all(1); out = {}

    def add(name, i, win, price, close=None):
        if len(i) < 30:
            out[name] = {"n": int(len(i))}; return
        out[name] = {"n": int(len(i)), "odds": round(float(np.mean(price)), 2), "hit": ci(win), "roi": ci(np.where(win, price - 1, -1)), **({"clv": ci(price * close - 1)} if close is not None else {})}

    i, j = np.where(((c - p) >= 0.10) & ok[:, None]); k = j != 1; add("market_against_model_10pp", i[k], y[i[k]] == j[k], odd["Max"][i[k], j[k]], cl[i[k], j[k]])
    ev = odd["Max"] * c - 1
    i, j = np.where((ev > 0.01) & (odd["Max"] * p > 1) & ok[:, None]); add("outlier_price_and_model_yes", i, y[i] == j, odd["Max"][i, j], cl[i, j])
    i, j = np.where((odd["Max"] * p - 1 > 0.05) & ok[:, None]); add("model_edge_only_5pct", i, y[i] == j, odd["Max"][i, j], cl[i, j])
    o, mo, mc = Y["o25"], mk["Avg"]["o25"], mk["AvgC"]["o25"]
    for name, s, v in (("over", ">2.5", 1), ("under", "<2.5", 0)):
        a, b, best = e["Avg" + s].values, e["AvgC" + s].values, e["MaxC" + s].values
        i = np.where((a / b - 1 >= 0.04) & np.isfinite(best) & np.isfinite(mc).all(1))[0]
        add(f"drop4_{name}_early_price", i, o[i] == v, a[i], mc[i, v]); add(f"drop4_{name}_best_late_price", i, o[i] == v, best[i], mc[i, v])
    return out


if __name__ == "__main__":
    {"cv": cv, "exam": exam}[sys.argv[1]]()
