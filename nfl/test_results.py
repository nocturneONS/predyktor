"""Uruchom: python -m unittest nfl.test_results"""
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from f1.results import race_result, season_rows
from nfl.results import finished

HEAD = "game_id,game_type,gameday,gametime,away_team,away_score,home_team,home_score,result,overtime\n"


class Results(unittest.TestCase):
    def test_nfl(self):
        now = datetime(2027, 1, 4, 12, tzinfo=timezone.utc)
        text = HEAD + "a,REG,2027-01-03,20:20,DEN,20,NE,20,0,1\nb,REG,2027-01-03,13:00,OAK,7,KC,24,17,0\nc,REG,2027-01-04,20:15,HOU,,GB,,,\nd,REG,2027-01-03,16:25,DET,10,CHI,3,,\ne,REG,2026-11-01,13:00,DET,10,CHI,3,-7,0\n"
        rows = finished(text, now)
        self.assertEqual([(r["id"], r["home"], r["away"], r["hs"], r["as"], r["finish"]) for r in rows], [("a", "NE", "DEN", 20, 20, "AOT"), ("b", "KC", "LV", 24, 7, "FT")])  # trwający i stary mecz odpadają, remis zostaje
        self.assertEqual(rows[0]["start"], datetime(2027, 1, 4, 1, 20, tzinfo=timezone.utc))

    def test_f1(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Path(tmp) / "2027"; a, b = s / "races/01-bahrain", s / "races/02-china"; a.mkdir(parents=True); b.mkdir()
            race = lambda n, g, d: f"round: {n}\ndate: {d}\ntime: 15:00\ngrandPrixId: {g}\n"
            (a / "race.yml").write_text(race(1, "bahrain", "2027-03-14")); (b / "race.yml").write_text(race(2, "china", "2027-03-21"))
            row = lambda p, d, c: f'- position: {p}\n  driverId: {d}\n  constructorId: {c}\n'
            (a / "race-results.yml").write_text(row(1, "max-verstappen", "red-bull") + row(2, "lando-norris", "mclaren") + row("DNF", "lance-stroll", "aston-martin") + row("DNS", "arvid-lindblad", "racing-bulls"))
            (a / "qualifying-results.yml").write_text(row(1, "lando-norris", "mclaren"))
            self.assertEqual(race_result(a), {"order": {"max-verstappen": 1, "lando-norris": 2, "lance-stroll": 0}, "quali": {"lando-norris": 1}, "car": "red-bull", "pole": "lando-norris"})
            rows = season_rows(s); self.assertEqual([(r["race"], bool(r["result"])) for r in rows], [("bahrain", True), ("china", False), ("championship", False)])
            (b / "race-results.yml").write_text(row(1, "lando-norris", "mclaren")); (s / "driver-standings.yml").write_text(row(1, "lando-norris", "x")); (s / "constructor-standings.yml").write_text("- position: 1\n  constructorId: mclaren\n")
            self.assertEqual(season_rows(s)[-1]["result"], {"order": {"lando-norris": 1, "mclaren": 1}})


if __name__ == "__main__":
    unittest.main()
