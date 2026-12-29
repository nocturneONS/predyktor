"""Uruchom: python -m us.test_daily"""
import json

import pandas as pd

from us.daily import fresh, nba, nhl, records, upcoming

# Dzień meczu to dzień w USA: 2:00 w nocy UTC należy do poprzedniego dnia.
u = upcoming([("LAL", "PHI", "2026-12-28T02:00:00Z"), ("CLE", "ATL", "2026-12-27T20:30:00Z")])
assert u["home"].tolist() == ["CLE", "LAL"] and u["day"].dt.day.tolist() == [27, 27]
assert len(fresh(u, {(pd.Timestamp("2026-12-27"), "CLE", "ATL")})) == 1

far = "2027-06-20T00:00:00Z"
for run, home, away, back, lo, hi in ((nba, "OKC", "WAS", ("WAS", "OKC"), 200, 260), (nhl, "EDM", "SJS", ("SJS", "EDM"), 4.5, 7.5)):
    first, results = run([(home, away, "2027-06-18T00:00:00Z"), (*back, far), ("XXX", home, far)])
    assert len(first) == 2 and first["p_home"].between(0.05, 0.95).all() and first["total"].between(lo, hi).all()
    # Ta sama para u siebie ma większą szansę niż na wyjeździe; przewaga i szansa wskazują tę samą stronę, jeśli nie jest wyrównana.
    p = first["p_home"].tolist(); assert p[0] > 1 - p[1], p
    # Predykcja nie zależy od innych meczów w ofercie, poza dniem odpoczynku.
    alone, _ = run([(home, away, "2027-06-18T00:00:00Z")]); assert abs(alone["p_home"][0] - p[0]) < 1e-9
    r = records(first); json.dumps(r, allow_nan=False); assert r[0]["game_day"] == "2027-06-17" and (r[0]["p_draw60"] is None) == (run is nba)
    if run is nhl: assert (first["p_home60"] + first["p_draw60"]).between(0.2, 0.95).all()
    assert (results["hs"] != results["as_"]).all() and len(results) > 400
print("ok: suche predykcje")

# Zapasowe wyniki (us/backup.py): ten sam zapis co z API-Sports.
from us import backup

old = pd.Timestamp("2026-12-01")
for f, n in ((backup.nba, 150), (backup.nhl, 120)):
    rows = f(old); json.dumps(rows, allow_nan=False); assert len(rows) > n and len({r["id"] for r in rows}) == len(rows), len(rows)
    assert all(r["hs"] != r["as_"] and r["finish"] in ("FT", "AOT", "AP") for r in rows)
    if f is backup.nba: assert sum(r["q1h"] is not None for r in rows) > .9 * len(rows) and .01 < sum(r["finish"] == "AOT" for r in rows) / len(rows) < .15
    else: assert all((r["finish"] == "FT") == (r["h60"] != r["a60"]) for r in rows) and .1 < sum(r["finish"] != "FT" for r in rows) / len(rows) < .4
print("ok: zapasowe wyniki")
