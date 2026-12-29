"""Uruchom: python -m nfl.test_model (bez sieci: mały wymyślony terminarz)."""
import numpy as np
import pandas as pd

from nfl.features import build
from nfl.model import fit, predict
from us.daily import nfl_from, records

rng = np.random.default_rng(3); teams = ["KC", "BUF", "DET", "GB", "SF", "LA", "NYJ", "CHI"]; good = {t: 6 - 2 * i for i, t in enumerate(teams)}; games, stats = [], []
for season in range(2001, 2009):
    for week in range(1, 15):
        order = rng.permutation(teams)
        for h, a in zip(order[:4], order[4:]):
            gid, day = f"{season}_{week:02d}_{a}_{h}", pd.Timestamp(f"{season}-09-05") + pd.Timedelta(days=7 * week); m = good[h] - good[a] + 2 + rng.normal(0, 8); last = season == 2008 and week == 14
            hs, as_ = max(0, round(22 + m / 2)), max(0, round(22 - m / 2)); hs += hs == as_
            games.append(dict(game_id=gid, season=season, week=week, day=day, gameday=str(day.date()), gametime="13:00", game_type="REG", location="Home", roof="outdoors", home_team=h, away_team=a, home_qb_id=None if last else "q" + h, away_qb_id=None if last else "q" + a, home_score=np.nan if last else hs, away_score=np.nan if last else as_))
            if not last: stats += [dict(game_id=gid, team=t, attempts=30, sacks_suffered=2, passing_epa=s * 1.2, carries=25, rushing_epa=s * .3) for t, s in ((h, m), (a, -m))]
g, t = pd.DataFrame(games), pd.DataFrame(stats); d = build(g, t); new = d[d["margin"].isna()]; p = predict(fit(d), new)
assert len(new) == 4 and p["p_home"].between(.02, .98).all() and p["m_total"].between(30, 60).all()
for r in p.itertuples():  # wyraźnie lepsza drużyna jest faworytem, a przewaga i szansa wskazują tę samą stronę
    if abs(good[r.home] - good[r.away]) >= 6: assert (r.p_home > .5) == (good[r.home] > good[r.away]), r
    assert (r.p_home > .55) <= (r.m_margin > 0)
# Cechy meczu zależą tylko od wcześniejszych: zmiana ostatnich wyników nie rusza starych wierszy.
g2 = g.copy(); g2.loc[g2.index[-12:-4], "home_score"] = 60.0; same = build(g2, t); assert np.allclose(d["pts"][:-12], same["pts"][:-12]) and not np.allclose(d["pts"][-4:], same["pts"][-4:])
x = new.iloc[0]; f, res = nfl_from([(x.home, x.away, f"{x.day.date()}T18:00:00Z"), (x.home, x.away, f"{(x.day + pd.Timedelta(days=9)).date()}T18:00:00Z")], d, fit, predict)
r = records(f); assert len(r) == 1 and r[0]["model"] == "nfl-v1" and r[0]["p_home60"] is None and len(res) == 52
print("ok: model NFL")
