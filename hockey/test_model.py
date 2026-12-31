"""Testy modelu NHL: brak podglądu przyszłości, zgodność z kursami, sensowne szanse."""
import numpy as np
import pandas as pd

from hockey.features import FEATURES, build, load, odds
from hockey.model import fit, predict, table

m, g = load()
assert len(m) > 17000 and m["won"].isin([0.0, 1.0]).all() and (m.loc[m["ot"], "reg_h"] == m.loc[m["ot"], "reg_a"]).mean() > 0.99
M, B = m[m["season"].isin([2023, 2024])].reset_index(drop=True), g[g["season"].isin([2023, 2024])]
full = build(M, B)

# 1. Obcięcie przyszłości nie zmienia żadnej cechy wcześniejszych meczów.
cut = pd.Timestamp("2024-12-20")
early = build(M[M["day"] < cut], B[B["gameDate"] < 20241220])
a, b = full.iloc[: len(early)][FEATURES].to_numpy(float), early[FEATURES].to_numpy(float)
assert len(early) > 1500 and np.allclose(a, b), "cecha zależy od przyszłych meczów"

# 2. Mecz nie widzi własnego wyniku ani własnych interwencji bramkarza.
last = early.iloc[-1]["gameId"]; x = M[M["day"] < cut].copy(); y = B[B["gameDate"] < 20241220].copy()
x.loc[x["gameId"] == last, ["reg_h", "flurryScoreVenueAdjustedxGoalsFor", "xf5"]] += 5; x.loc[x["gameId"] == last, "won"] = 1 - x.loc[x["gameId"] == last, "won"]
y.loc[y["gameId"] == last, ["goals", "flurryAdjustedxGoals"]] += 4
c = build(x, y).set_index("gameId").loc[last, FEATURES].to_numpy(float)
assert np.allclose(c, early.set_index("gameId").loc[last, FEATURES].to_numpy(float)), "mecz widzi własny wynik"

# 3. Kursy: komplet i zgodny zwycięzca.
o = m[m["season"] >= 2025].merge(odds().drop(columns=["home", "away"]).assign(team=odds()["home"], team_a=odds()["away"], z=odds()["w"]), on=["day", "team", "team_a"])
assert len(o) > 1900 and (o["won"] == o["z"]).mean() > 0.995

# 4. Szanse sumują się i mieszczą w granicach.
d = table(full); r = predict(fit(d[d["season"] == 2023]), d[d["season"] == 2024])
assert r["p_home"].between(0.1, 0.9).all() and r["p_draw60"].between(0.1, 0.35).all()
assert (r["over45"] > r["over55"]).all() and (r["over55"] > r["over65"]).all() and abs(r["m_total"].mean() - r["total"].mean()) < 0.5
print("ok: model NHL")

# Mecz rozstrzygnięty karnymi ma zwycięzcę także wtedy, gdy plik z kursami jest spóźniony (31.12.2026: NSH@TBL i BUF@FLA zostały bez rozliczenia).
def shootouts():
    import pandas as pd
    from hockey.features import _read, load
    from us.backup import nhl
    m, _ = load(); m = m.set_index("gameId"); s = _read("shootouts"); assert len(s) and set(s["gameId"]) <= set(m.index)
    assert not [r.gameId for r in s.itertuples() if (m.at[r.gameId, "won"] == 1) != (r.winner == r.home)]
    r = {x["id"]: x for x in nhl(pd.Timestamp("2026-12-29"))}
    assert [(r[k]["hs"], r[k]["as_"], r[k]["h60"], r[k]["a60"], r[k]["finish"]) for k in ("zapas-2026-12-29-TBL-NSH", "zapas-2026-12-30-FLA-BUF")] == [(4, 5, 4, 4, "AP"), (4, 3, 3, 3, "AP")]


shootouts()
