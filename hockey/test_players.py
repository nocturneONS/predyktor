"""python -m hockey.test_players"""
import unittest

import numpy as np
import pandas as pd

from hockey import players as h


def world(games=120):
    rng, out = np.random.default_rng(5), []
    for i in range(games):
        day = pd.Timestamp("2025-10-01") + pd.Timedelta(days=2 * i); season = 2025 if i < games // 2 else 2026
        for pid, name, team, shots in ((1, "Zed Zeta", "T.B", 4.0), (2, "Yan Yota", "BOS", 1.6), (3, "Elias Twin", "BOS", 2.0), (4, "Elias Twin", "BOS", 2.0)):
            for sit in ("all", "5on5"):
                n = int(rng.poisson(shots)); goals = int(rng.binomial(n, .12)); a = int(rng.poisson(.4))
                out.append(dict(playerId=pid, season=season, name=name, gameId=season * 10 ** 6 + i, playerTeam=team, opposingTeam="BOS" if team == "T.B" else "T.B", home_or_away="HOME" if team == "BOS" else "AWAY", gameDate=int(day.strftime("%Y%m%d")), situation=sit, icetime=1100 if i % 9 or pid != 2 else 0,
                                I_F_goals=goals, I_F_primaryAssists=a, I_F_secondaryAssists=0, I_F_shotsOnGoal=n, I_F_shotAttempts=n + 2, I_F_xGoals=n * .1))
    return pd.DataFrame(out)


class Players(unittest.TestCase):
    def setUp(self): self.t = h.table(world()); h.FIRST = 2025

    def test_table(self):
        self.assertEqual(set(self.t["team"]), {"TBL", "BOS"}); self.assertEqual(len(self.t), 480 - 14); self.assertTrue((self.t["points"] == self.t["goals"] + self.t["assists"]).all())

    def test_no_leak(self):
        d = h.build(self.t, "shots"); last = self.t["game_id"].max(); t2 = self.t.copy(); t2.loc[t2["game_id"] == last, ["shots", "att", "toi"]] = 50; b = h.build(t2, "shots")
        pd.testing.assert_frame_equal(d[d["game_id"] == last][h.FEATURES], b[b["game_id"] == last][h.FEATURES])

    def test_predictions(self):
        def model(stat): d = h.build(self.t, stat); return h.Player(d[d["season"] >= 2025], stat)
        h.Player.saved = staticmethod(model)
        a = h.upcoming(self.t, [("BOS", "TBL", pd.Timestamp("2026-06-10T23:00:00Z"))]); r = h.predictions(self.t, a); s = {x["player"]: x for x in r if x["stat"] == "shots"}
        self.assertNotIn("elias twin", s); self.assertAlmostEqual(s["zed zeta"]["mean"], 4, delta=.8); p = s["zed zeta"]["over_p"]; self.assertTrue(all(x >= y for x, y in zip(p, p[1:]))); self.assertEqual((s["zed zeta"]["x0"], s["zed zeta"]["step"], s["zed zeta"]["game_day"]), (.5, 1.0, "2026-06-10"))
        played = self.t.iloc[-1]; self.assertEqual(len(h.upcoming(self.t, [("BOS", "TBL", (played["day"] + pd.Timedelta(hours=23)).tz_localize("UTC"))])), 0)

    def test_form_and_settlement(self):
        f = {x["key"]: x for x in h.form(self.t)}; self.assertNotIn("elias twin", f); g = f["zed zeta"]["stats"]["games"]; self.assertEqual(len(g[0]), 8); self.assertGreater(g[0][0], g[1][0])
        n = h.numbers(self.t)[-1]; self.assertEqual((n["home"], n["away"]), ("BOS", "TBL")); self.assertNotIn("elias twin", n["players"]); self.assertEqual(set(n["players"]["zed zeta"]), set(h.STATS))

    def test_wider_line_is_harder(self):
        d = h.build(self.t, "shots"); m = h.Player(d[d["season"] == 2025], "shots"); self.assertGreater(float(m.over(4, 1.5)), float(m.over(2, 1.5))); self.assertGreater(float(m.over(4, 1.5)), float(m.over(4, 2.5)))


if __name__ == "__main__": unittest.main()
