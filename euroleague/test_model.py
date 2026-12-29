"""Uruchom: python -m euroleague.test_model (bez sieci; archiwum z repozytorium)."""
import numpy as np
import pandas as pd

from euroleague.model import build, fit, load, predict
from us.daily import euroleague_from, records

d = load(); assert len(d) > 3000 and {"RMA", "ZAL", "bc-khimki"} <= set(d["home"]) and "khimki-bc" not in set(d["home"])
b = build(d); assert len(b) == len(d) and not b[["net", "form", "sum", "form_sum", "lg", "rest"]].isna().any().any()
# Cechy meczu zależą tylko od wcześniejszych: zmiana ostatnich wyników nie rusza starych wierszy.
x = d.copy(); x.loc[x.index[-20:], "hs"] = 130; c = build(x); assert np.allclose(b["net"][:-19], c["net"][:-19]) and not np.allclose(b["net"][-5:], c["net"][-5:])
# Dogrywka to prawie remis: nie zawyża ocen punktami z dodatkowych minut.
y = d.iloc[:1].assign(hs=100, gs=98, ot=1); nxt = d.iloc[:1].assign(day=d["day"][0] + pd.Timedelta(days=7)); a = build(pd.concat([y, nxt], ignore_index=True))["sum"]; o = build(pd.concat([y.assign(ot=0), nxt], ignore_index=True))["sum"]; assert a[1] < o[1]
m = fit(b); p = predict(m, b[b["season"] == 2025]); assert p["p_home"].between(.05, .98).all() and .55 < ((p["p_home"] > .5) == (p["margin"] > 0)).mean() < .8 and p["m_total"].between(140, 200).all()
# Wymyślony trwający sezon: Real wygrywa wszystko, ASVEL przegrywa; mecz z oferty, który już się odbył, wypada.
teams = ["RMA", "ASV", "ZAL", "PAO"]; cur = [(f"2026-1{1 if i < 15 else 2}-{1 + i % 15 * 1:02d}", h, w, 95 if h == "RMA" else 70 if h == "ASV" else 82, 95 if w == "RMA" else 70 if w == "ASV" else 80, 0) for i, (h, w) in enumerate([(a, b) for a in teams for b in teams if a != b] * 2)]
last = cur[-1]; f, res = euroleague_from([("RMA", "ASV", "2026-12-30T19:00:00Z"), ("ASV", "RMA", "2027-01-08T19:00:00Z"), (last[1], last[2], last[0] + "T19:00:00Z")], cur, 2026); r = records(f)
assert len(r) == 2 and len(res) == len(cur) and r[0]["home"] == "RMA" and r[0]["model"] == "euroleague-v1" and r[0]["p_home60"] is None and r[0]["p_home"] > .75 and r[1]["p_home"] < .5 and r[0]["margin"] > 0, r
assert (r[0]["game_day"], r[1]["game_day"]) == ("2026-12-30", "2027-01-08")
print("ok: model Euroligi")
