"""Testy modelu NBA: brak podglądu przyszłości, transfery, zgodność z kursami."""
import numpy as np
import pandas as pd

from basketball.features import FEATURES, attach_odds, build, load
from basketball.kaggle_archive import season
from basketball.model import MARGIN, TOTAL, fit, predict, table

players, teams, odds = load()
P, T = players[players["season"].isin([2023, 2024])], teams[teams["season"].isin([2023, 2024])]
full = build(P, T)

# 1. Obcięcie przyszłości nie zmienia żadnej cechy wcześniejszych meczów.
cut = pd.Timestamp("2023-12-20")
early = build(P[P["gameDate"] < cut], T[T["gameDate"] < cut])
assert len(early) > 1500
a, b = full.set_index("gameId").loc[early["gameId"], FEATURES], early.set_index("gameId")[FEATURES]
assert np.allclose(a.to_numpy(float), b.to_numpy(float)), "cecha zależy od przyszłych meczów"

# 2. Wynik i statystyki danego meczu nie wpływają na jego własne cechy.
last = early.iloc[-1]["gameId"]; day = P["gameDate"] < cut; t = T[T["gameDate"] < cut].copy(); p = P[day].copy()
t.loc[t["gameId"] == last, ["teamScore", "opponentScore", "fieldGoalsMade", "turnovers"]] += 40
p.loc[p["gameId"] == last, ["points", "plusMinusPoints", "assists"]] += 30
c = build(p, t).set_index("gameId")
assert np.allclose(c.loc[last, FEATURES].to_numpy(float), b.loc[last].to_numpy(float)), "mecz widzi własny wynik"

# 3. Kursy przypięte do właściwego meczu i strony.
g = attach_odds(full, odds)
assert g["line"].notna().mean() > 0.995 and ((g["hs"] == g["score_home"]) & (g["as_"] == g["score_away"])).mean() > 0.995
assert g["line"].corr(g["hs"] - g["as_"]) > 0.35

# 4. Prognozy mieszczą się w rozsądnych granicach.
d = table(g); r = predict(fit(d[d["season"] == 2023]), d[d["season"] == 2024])
assert not r[MARGIN + TOTAL + ["m_margin", "m_total"]].isna().any().any()
assert r["p_home"].between(0.01, 0.99).all() and abs(r["m_total"].mean() - r["points"].mean()) < 8

# 5. Sezon przerwany pandemią.
s = season(pd.Series(pd.to_datetime(["2020-08-15", "2020-10-11", "2020-12-22", "2026-10-20", "2026-06-13"])))
assert s.tolist() == [2020, 2020, 2021, 2027, 2026]
print("ok: model NBA")
