"""python -m unittest standings.test_logos"""
import unittest
from unittest import mock

from standings import logos as l


class Logos(unittest.TestCase):
    def test_infobox(self):
        self.assertEqual(l.logo_file("{{Infobox basketball club\n| name = X\n| logo = San Antonio Spurs.svg\n}}", False), "San Antonio Spurs.svg")
        self.assertEqual(l.logo_file("{{Infobox NHL team\n| logo_image = [[File:Boston_Bruins.svg|class=skin-invert|200px]]\n}}", False), "Boston Bruins.svg")
        self.assertEqual(l.logo_file("{{Infobox sports team\n| logo = \n| sport = [[Esports]]\n| logo = Team Vitality logo.svg<ref>x</ref>\n}}", True), "Team Vitality logo.svg")
        self.assertIsNone(l.logo_file("{{Infobox album\n| cover = Legacy.jpg\n| logo = Legacy.png\n}}", True)); self.assertIsNone(l.logo_file("{{Infobox esports team\n| image = Photo.jpg\n}}", True))

    def test_key(self):
        self.assertEqual(l.key("Team Vitality"), l.key("Vitality")); self.assertEqual(l.key("FaZe Clan"), "faze"); self.assertNotEqual(l.key("Team Spirit Academy"), l.key("Spirit")); self.assertEqual(l.key("St. Louis Blues"), "stlouisblues")
        for t in l.names().values(): self.assertEqual(len({l.key(n) for n in t}), len(t), "dwie drużyny mają ten sam klucz")

    def test_free_flag_and_host(self):
        def ask(**p):
            return {"redirects": [{"from": "File:A.svg", "to": "File:B.svg"}], "pages": [{"title": "File:B.svg", "imagerepository": "shared", "imageinfo": [{"thumburl": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a.png?utm_source=x", "thumbwidth": 120, "thumbheight": 90, "descriptionurl": "d"}]},
                    {"title": "File:C.svg", "imagerepository": "local", "imageinfo": [{"thumburl": "https://upload.wikimedia.org/wikipedia/en/thumb/c.png", "thumbwidth": 120, "thumbheight": 90, "descriptionurl": "d", "extmetadata": {"NonFree": {"value": "true"}}}]},
                    {"title": "File:D.svg", "imagerepository": "shared", "imageinfo": [{"thumburl": "https://example.com/d.png", "thumbwidth": 1, "thumbheight": 1, "descriptionurl": "d"}]}]}
        with mock.patch.object(l, "ask", ask): got = l.images(["A.svg", "C.svg", "D.svg"])
        self.assertEqual({k: v["free"] for k, v in got.items()}, {"A.svg": True, "C.svg": False}); self.assertNotIn("?", got["A.svg"]["u"])


if __name__ == "__main__":
    unittest.main()
