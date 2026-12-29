import unittest
from datetime import date

from euroleague.archive import read, team


class Archive(unittest.TestCase):
    def test_team(self):
        for cell, want in (("[[PBC CSKA Moscow|CSKA Moscow]] {{flagicon|RUS}}", "pbc-cska-moscow"), ("{{flagicon|ESP}} [[Real Madrid Baloncesto|Real Madrid]]", "RMA"), ("[[Saski Baskonia|TD Systems Baskonia]]", "BAS"), ("[[Olimpia Milano|AX Armani Exchange]]", "MIL"), ("[[AS Monaco Basket|AS Monaco]]", "as-monaco-basket")):
            self.assertEqual(team(cell), want)

    def test_read(self):
        box = "{{basketballbox collapsible|date=12 October 2016|teamA=[[PBC CSKA Moscow|CSKA Moscow]]|scoreA='''%s'''|scoreB=%s|teamB=[[KK Crvena zvezda|Crvena zvezda mts]]|OT=%s}}"
        got, odd = read(box % (90, 85, "10–5") + box % ("", "", "") + (box % (88, 88, "")).replace("12 October", "13 October")); self.assertEqual(got, [(date(2016, 10, 12), "pbc-cska-moscow", "CZV", 90, 85, True)]); self.assertEqual(odd, 1)


if __name__ == "__main__":
    unittest.main()
