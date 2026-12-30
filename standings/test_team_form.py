"""python -m unittest standings.test_team_form"""
import unittest

from standings import team_form as t


class TeamForm(unittest.TestCase):
    def test_football_numbers_match_the_csv(self):
        rows = {r["key"]: r["stats"] for r in t.football()}
        self.assertGreater(len(rows), 200); self.assertEqual(len(rows), len(t.football()))  # nazwy drużyn nie powtarzają się między ligami
        a = rows["Arsenal"]; self.assertEqual(a["n"], len(a["games"])); self.assertTrue(0.3 < a["s"]["xg"] < 4 and 1 < a["s"]["sot"] < 12 and 5 < a["s"]["conv"] < 80)
        # Kartki to suma obu drużyn, więc ten sam mecz ma u obu stron te same liczby.
        self.assertTrue(all(len(g) in (5, 7) for r in rows.values() for g in r["games"])); self.assertGreater(sum(len(g) == 7 for g in a["games"]), 10)
        same = [(g, o) for g in a["games"] for o in rows[g[1]]["games"] if o[0] == g[0]]; self.assertTrue(same and all(g[5:] == o[5:] for g, o in same))
        # xG strzelone i stracone w całej lidze to te same gole.
        e0 = [r for r in rows.values() if r["league"] == "E0"]; self.assertAlmostEqual(sum(r["s"]["xg"] * r["n"] for r in e0), sum(r["s"]["xga"] * r["n"] for r in e0), delta=2)
        for k, r in rows.items():
            for opp, x in r["h2h"].items(): self.assertEqual(x[:3], rows[opp]["h2h"][k][:3][::-1], (k, opp)); self.assertLessEqual(len(x[3]), 5)

    def test_nhl(self):
        rows = {r["key"]: r["stats"] for r in t.nhl()}
        self.assertEqual(len(rows), 32); self.assertTrue(all(g[3] != g[4] for r in rows.values() for g in r["games"]))
        for r in rows.values(): self.assertTrue(1.5 < r["s"]["gf"] < 5 and 18 < r["s"]["sog"] < 42 and 2 < r["s"]["pp"] < 16, r["s"])
        self.assertGreater(sum(rows["LAK"]["h2h"]["SJS"][:3]), 40)  # dawne skróty L.A i S.J
        self.assertEqual(rows["BOS"]["h2h"]["TOR"][:3], rows["TOR"]["h2h"]["BOS"][:3][::-1])

    def test_nfl(self):
        head = "game_id,season,gameday,home_team,away_team,home_score,away_score,result\n"
        games = head + "2025_01_KC_BUF,2025,2025-09-07,KC,BUF,20,27,-7\n2026_01_BUF_KC,2026,2026-09-13,BUF,KC,24,24,0\n2026_02_KC_OAK,2026,2026-09-20,KC,OAK,31,10,21\n2026_17_KC_BUF,2026,2027-01-03,KC,BUF,NA,NA,NA\n"
        week = "game_id,team,passing_yards,rushing_yards,sack_yards_lost,passing_interceptions,fumbles_lost_total\n2026_02_KC_OAK,KC,250,120,-10,1,0\n2026_02_KC_OAK,OAK,180,70,-20,2,1\n"
        r = {x["key"]: x["stats"] for x in t.nfl(games, week)}; self.assertEqual(set(r), {"KC", "BUF", "LV"})
        self.assertEqual(r["KC"]["s"], {"npf": 27.5, "npa": 17.0, "nyds": 360.0, "nydsa": 230.0, "ntov": 1.0}); self.assertEqual(r["KC"]["h2h"]["BUF"][:3], [0, 1, 1]); self.assertEqual(r["BUF"]["h2h"]["KC"][:3], [1, 1, 0])

    def test_euroleague(self):
        r = {x["key"]: x["stats"] for x in t.euroleague([("2026-12-29", "RMA", "OLY", 90, 80, 0), ("2026-12-20", "OLY", "RMA", 70, 60, 0)])}
        self.assertEqual(r["RMA"]["s"], {"epf": 75.0, "epa": 75.0, "won": 50, "etp": 150.0}); self.assertEqual(r["RMA"]["games"][0], ["2026-12-29", "OLY", 1, 90, 80])
        self.assertGreater(sum(r["RMA"]["h2h"]["OLY"][:3]), 15); self.assertEqual(r["RMA"]["h2h"]["OLY"][:3], r["OLY"]["h2h"]["RMA"][:3][::-1])


if __name__ == "__main__":
    unittest.main()
