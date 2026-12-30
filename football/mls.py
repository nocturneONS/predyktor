"""Egzamin modelu w MLS i test typu na remis (właściciel, 30.12.2026, 12:34). Zawsze uczenie na wcześniejszych sezonach, ocena na następnym.

python -m football.mls   -> football/mls_report.json
Kursy zamknięcia z football-data.co.uk: Avg to średnia, Max najwyższy z kilkudziesięciu firm. Nasze sześć firm da coś pomiędzy.
"""
from __future__ import annotations

import json

import numpy as np

from football.data import ROOT, fair, features, load, targets, with_extra
from football.model import CHOSEN, START, fit_predict, logloss

SEASONS = range(2019, 2027)
EDGE, ODDS = .03, (3.0, 4.5)  # te same liczby co MLS_DRAW w workers/shared/drop-rules.ts


def bets(win, price) -> dict:
    r = np.where(win, price - 1, -1); return {"bets": int(len(r)), "hit": round(float(np.mean(win)), 3), "odds": round(float(np.mean(price)), 2), "return_pct": round(100 * float(r.mean()), 1), "error_pct": round(196 * float(r.std()) / len(r) ** .5, 1)} if len(r) else {"bets": 0}


def main() -> None:
    d = with_extra(load()); X, _, ready = features(d); Y = targets(d); mls = (d["Div"] == "MLS").to_numpy(); P = {t: np.full((len(d), 3 if t == "1x2" else 2), np.nan) for t in Y}
    for s in SEASONS:
        te = ready & mls & (d["season"] == str(s)).to_numpy(); tr = ready & (d["date"] < f"{s}-01-15").to_numpy() & (d["date"] >= START).to_numpy()
        for t, y in Y.items(): P[t][te] = fit_predict(CHOSEN[t], X, y, tr, te)
    ok = np.isfinite(P["1x2"]).all(1); m = fair(d, ["AvgCH", "AvgCD", "AvgCA"]); both = ok & np.isfinite(m).all(1); y, p = Y["1x2"], P["1x2"]
    out = {"seasons": f"{SEASONS[0]}-{SEASONS[-1]}", "last_game": str(d[mls]["date"].max().date()), "matches": int(ok.sum()), "accuracy": round(100 * float((p[ok].argmax(1) == y[ok]).mean()), 1), "accuracy_odds": round(100 * float((m[both].argmax(1) == y[both]).mean()), 1),
           "logloss": {"model": round(float(logloss(p[both], y[both]).mean()), 4), "odds": round(float(logloss(m[both], y[both]).mean()), 4)}}
    for t, name in (("o25", "over25"), ("btts", "btts")):
        q = P[t][ok][:, 1]; z = Y[t][ok]; out[name] = {"said": round(float(q.mean()), 3), "happened": round(float(z.mean()), 3), "logloss": round(float(logloss(P[t][ok], z).mean()), 4), "constant": round(float(-(z.mean() * np.log(z.mean()) + (1 - z.mean()) * np.log(1 - z.mean()))), 4)}
    share = lambda mask: round(100 * float((y[mask] == 1).mean()), 1); recent = (d["date"] >= "2015-07-01").to_numpy()
    top, avg = d["MaxCD"].to_numpy(), d["AvgCD"].to_numpy(); draw = {"happened_mls": share(mls & recent), "happened_12_leagues": share(~mls & recent), "exam": {"model": round(100 * float(p[both, 1].mean()), 1), "odds": round(100 * float(m[both, 1].mean()), 1), "happened": share(both)}}
    for edge in (0, .02, .03, .05):
        j = both & (p[:, 1] - m[:, 1] >= edge) & (avg >= ODDS[0]) & (avg <= ODDS[1]); draw[f"edge_{round(100 * edge)}pp"] = {"best_price": bets(y[j] == 1, top[j]), "average_price": bets(y[j] == 1, avg[j])}
    j = both & (p[:, 1] - m[:, 1] >= EDGE) & (avg >= ODDS[0]) & (avg <= ODDS[1]); draw["by_season"] = {str(s): bets(y[k] == 1, top[k]) for s in SEASONS if (k := j & (d["season"] == str(s)).to_numpy()).any()}
    out["draw"] = draw; (ROOT / "football" / "mls_report.json").write_text(json.dumps(out, indent=1) + "\n"); print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
