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
    book = lambda provider, h, x, a, over, first=None: {"provider": provider, "odds": {"home": h, "draw": x, "away": a, "over25": over, "under25": 2.0}, "open": {"over25": first or over, "under25": 1.95}}
    p = {"home": 0.4, "away": 0.3, "over25": 0.5, "under25": 0.5}
    s = market_signals(p, [book("superbet", 1.6, 4.0, 6.0, 1.8, 1.9), book("sts", 1.62, 4.0, 5.8, 1.78, 1.9), book("lvbet", 1.58, 4.1, 6.0, 1.86)])
    assert [(x["type"], x["pick"], x["price"], x["provider"]) for x in s] == [("market_against_model", "home", 1.62, "sts"), ("odds_drop", "over25", 1.86, "lvbet")], s
    assert not market_signals({"home": 0.5, "away": 0.4, "over25": 0.5, "under25": 0.5}, [{"provider": "sts", "odds": {"home": 3.2, "draw": 1.8, "away": 4.5}, "open": {}}])
    assert not market_signals(p, [])
    print(f"predict: OK ({len(got)} meczów, największa różnica {diff.max():.5f})")


if __name__ == "__main__":
    main()
