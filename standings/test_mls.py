"""python -m unittest standings.test_mls"""
import tempfile
import unittest
from datetime import date
from pathlib import Path

from standings import mls, team_form
from standings.build import CLUBS, paint
from standings.clubs import ARTICLES

HEAD = "Country,League,Season,Date,Time,Home,Away,HG,AG,Res\n"


def file(rows):
    f = Path(tempfile.mkdtemp()) / "USA.csv"; f.write_text(HEAD + "".join(f"USA,MLS,{s},{d},23:00,{h},{a},{x},{y},\n" for s, d, h, a, x, y in rows)); return f


class Mls(unittest.TestCase):
    def test_archive(self):
        season, games = mls.games_of(mls.Path(__file__).resolve().parents[1] / "archiwum/Football/USA/USA.csv"); self.assertGreater(len(games), 100)
        self.assertEqual(len(mls.EAST | mls.WEST), 30); self.assertFalse(mls.EAST & mls.WEST); self.assertEqual(set(ARTICLES["MLS"]), mls.EAST | mls.WEST)
        t = paint(mls.mls(date.today())); self.assertEqual([len(x["rows"]) for x in t["tables"]], [15, 15])
        for x in t["tables"]:
            self.assertTrue(all("k" in r and "o25" in r and r["form"] for r in x["rows"])); pts = [(r["pts"], r["w"], r["gf"] - r["ga"]) for r in x["rows"]]; self.assertEqual(pts, sorted(pts, reverse=True)); self.assertEqual([r["pos"] for r in x["rows"]], list(range(1, 16)))

    def test_playoffs_do_not_count(self):
        teams = sorted(mls.EAST); rows = [("2027", f"{20 + i // 4 if i < 32 else 28:02d}/02/2027", teams[0], teams[1 + i % 14], 1, 0) for i in range(14)]
        season, games = mls.games_of(file(rows + [("2027", "15/05/2027", teams[0], teams[1], 0, 3)])); self.assertEqual((season, len(games)), ("2027", 14)); self.assertTrue(all(g[3:] == (1, 0) for g in games))

    def test_team_form(self):
        r = {x["key"]: x["stats"] for x in team_form.mls()}; self.assertEqual(len(r), 30); a = r["Inter Miami"]; self.assertEqual(a["league"], "MLS"); self.assertTrue(.8 < a["s"]["gf"] < 4 and 0 <= a["s"]["draws"] <= 60)
        self.assertEqual(a["h2h"]["Orlando City"][:3], r["Orlando City"]["h2h"]["Inter Miami"][:3][::-1]); self.assertFalse(set(r) & {x["key"] for x in team_form.football()})
        few = [("2026", f"{d:02d}/10/2026", "Austin FC", "FC Dallas", 1, 1) for d in range(1, 9)] + [("2027", "20/02/2027", "FC Dallas", "Austin FC", 2, 0)]; s = {x["key"]: x["stats"] for x in team_form.mls(file(few))}["FC Dallas"]
        self.assertEqual((s["n"], s["games"][0]), (9, ["2027-02-20", "Austin FC", 1, 2, 0])); self.assertEqual(s["s"]["draws"], 89)


if __name__ == "__main__":
    unittest.main()
