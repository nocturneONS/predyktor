"""python -m nfl.test_players"""
import unittest

import numpy as np
import pandas as pd

from nfl import players as n
from nfl.results import player_numbers


def world():
    """Dwie drużyny, 40 kolejek: ZZ łapie średnio 80 jardów, YY 30."""
    rng, p, s, g = np.random.default_rng(3), [], [], []
    for w in range(1, 41):
        gid = f"2026_{w:02d}_BUF_KC"; day = (pd.Timestamp("2025-01-01") + pd.Timedelta(days=7 * w)).date().isoformat()
        g.append(dict(game_id=gid, season=2026, week=w, gameday=day, home_team="KC", away_team="BUF", spread_line=3.0, total_line=47.0))
        for pid, name, team, avg in (("1", "Zed Zeta Jr.", "KC", 80), ("2", "Yan Yota", "BUF", 30)):
            s.append(dict(game_id=gid, season=2026, week=w, player=name.replace(" Jr.", ""), position="WR", team=team, opponent="BUF" if team == "KC" else "KC", offense_snaps=50))
            if pid == "2" and w % 10 == 0: continue  # na boisku, ale bez podania: ma być zero
            p.append(dict(player_id=pid, player_display_name=name, position="WR", season=2026, week=w, game_id=gid, team=team, opponent_team="BUF" if team == "KC" else "KC", completions=0, attempts=0, passing_yards=0, passing_tds=0, carries=0, rushing_yards=0, targets=8, receptions=5, receiving_yards=max(1, rng.normal(avg, 15))))
    return pd.DataFrame(p), pd.DataFrame(s), pd.DataFrame(g)


class Players(unittest.TestCase):
    def test_zero_games_and_names(self):
        p, s, _ = world(); t = n.table(p, s); self.assertEqual(len(t), 80); self.assertEqual((t["receiving_yards"] == 0).sum(), 4); self.assertEqual(n.key("Ja'Marr Chase"), "chase ja marr"); self.assertEqual(n.key("Michael Pittman Jr."), "michael pittman")
        r = player_numbers(t, {"2026_10_BUF_KC"}); self.assertEqual(r[0]["players"]["yan yota"]["rec_yds"], 0); self.assertGreater(r[0]["players"]["zed zeta"]["rec_yds"], 20)

    def test_no_leak_and_grid(self):
        p, s, g = world(); t, sch = n.table(p, s), n.schedule(g); d = n.build(t, sch, "rec_yds"); a = d[(d["player_id"] == "1")].reset_index(drop=True)
        self.assertTrue(np.isnan(a["fast"][0])); self.assertAlmostEqual(a["last"][5], a["y"][4])
        t2 = t.copy(); t2.loc[t2["game_id"] == "2026_40_BUF_KC", "receiving_yards"] = 999.0; b = n.build(t2, sch, "rec_yds"); c = ["fast", "slow", "last", "opp"]
        pd.testing.assert_frame_equal(d[d["game_id"] == "2026_40_BUF_KC"][c], b[b["game_id"] == "2026_40_BUF_KC"][c])  # wynik meczu nie zmienia cech sprzed meczu
        m = n.Player(d, "rec_yds"); _, step, over = n.grid(m, 80.0); self.assertTrue(all(x >= y for x, y in zip(over, over[1:]))); self.assertGreater(over[int(50 / step)], .75); self.assertLess(over[-1], .1)


if __name__ == "__main__": unittest.main()
