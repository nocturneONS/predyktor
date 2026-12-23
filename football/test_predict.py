"""Prognozowanie: zgodność z egzaminowaną ścieżką, brak remisów, odmowa przy nieznanych nazwach i starych wynikach."""
import numpy as np
import pandas as pd

from football.data import features, load, targets
from football.model import CHOSEN, START, fit_predict
from football.names import ALIASES, index, match
from football.predict import market_signals, predict


def main():
    d = load()
    season = d[d["date"] >= "2026-07-01"]
    for lg, g in season.groupby("Div"):
        teams = set(g["Home"]) | set(g["Away"]); ix = index(lg, teams)
        assert not set(ALIASES[lg]) - teams, (lg, set(ALIASES[lg]) - teams)
        for t in teams:
            assert match(ix, t) == t, (lg, t)
            for a in filter(None, ALIASES[lg].get(t, "").split("|")):
                assert match(ix, a) == t, (lg, t, a, match(ix, a))
    e0, sc = (index(lg, set(season[season.Div == lg]["Home"])) for lg in ("E0", "SC0"))
    assert match(e0, "Manchester Utd") == "Man United" and match(e0, "Manchester") is None
    assert match(sc, "Dundee Utd") == "Dundee United" and match(sc, "Dundee FC") == "Dundee"

    # Ukrywamy wszystko od jednej soboty: prognoza na ten dzień musi być identyczna jak z pełnego archiwum.
    cut = pd.Timestamp("2026-10-24")
    old, new = d[d["date"] < cut].reset_index(drop=True), d[d["date"] == cut]
    fx = [{"id": str(i), "league": r.Div, "start": f"{r.date.date()}T15:00:00Z", "home": r.Home, "away": r.Away} for i, r in new.iterrows()]
    got = {p["id"]: p for p in predict(fx, old)["predictions"]}
    assert len(got) > 30, len(got)
    X, _, ready = features(d); tr = ready & ((d["date"] >= START) & (d["date"] < cut)).values
    te = d.index.isin([int(i) for i in got]); ids = d.index[te]; Y = targets(d)
    want = fit_predict(CHOSEN["1x2"], X, Y["1x2"], tr, te)
    diff = np.array([abs(want[k, 0] - got[str(i)]["p"]["home"]) for k, i in enumerate(ids)])
    assert diff.max() < 1e-4, diff.max()
    assert all(set(p["p"]) == {"home", "away", "over25", "under25", "btts_yes", "btts_no"} for p in got.values())

    late = predict([{**fx[0], "start": "2026-12-26T15:00:00Z"}, {**fx[1], "home": "Nieznany Klub"}], old)
    assert not late["predictions"] and {s["reason"] for s in late["skipped"]} == {"stale_results", "unknown_team"}
    s = market_signals({"home": 0.4, "away": 0.3, "over25": 0.5, "under25": 0.5}, {"home": 1.6, "draw": 4.0, "away": 6.0, "over25": 1.8, "under25": 2.0}, {"over25": 1.9, "under25": 1.95})
    assert [(x["type"], x["pick"]) for x in s] == [("market_against_model", "home"), ("odds_drop", "over25")]
    assert not market_signals({"home": 0.5, "away": 0.4, "over25": 0.5, "under25": 0.5}, {"home": 3.2, "draw": 1.8, "away": 4.5}, {})
    print(f"predict: OK ({len(got)} meczów, największa różnica {diff.max():.5f})")


if __name__ == "__main__":
    main()
