import unittest

from scripts.sync_rankings import parse_atp, parse_wta, token_signature


class RankingParserTests(unittest.TestCase):
    def test_atp_rows_and_date(self):
        text = """Rankings Date:
Dec 7, 2026
Rank # Player
1 Zverev, Alexander (GER) 10350 6100 2460
2 Medvedev, Daniil 4220 510 1660
"""
        ranking_date, rows = parse_atp(text.replace("Dec 7, 2026", "Dec 7, 2026") + ("\n" + "\n".join(
            f"{n} Player, Test (POL) 100 50 20" for n in range(3, 104)
        )))
        self.assertEqual(ranking_date, "2026-12-07")
        self.assertEqual(rows[0]["name"], "Alexander Zverev")
        self.assertEqual(rows[0]["country_code"], "GER")
        self.assertIsNone(rows[1]["country_code"])

    def test_wta_previous_position_and_country(self):
        text = """WTA Singles Rankings
As of: 07 December 2026
Rank Prior Name Nat Points
1 (1) RYBAKINA, ELENA KAZ 8099 21
2 (4) ANDREEVA, MIRRA 7806 21
""" + "\n".join(f"{n} ({n}) PLAYER, TEST POL 500 20" for n in range(3, 104))
        ranking_date, rows = parse_wta(text)
        self.assertEqual(ranking_date, "2026-12-07")
        self.assertEqual(rows[0]["name"], "Elena Rybakina")
        self.assertEqual(rows[0]["previous_ranking"], 1)
        self.assertEqual(rows[0]["country_code"], "KAZ")
        self.assertIsNone(rows[1]["country_code"])

    def test_token_signature_is_order_independent_and_rejects_initials(self):
        self.assertEqual(token_signature("Alexander Zverev"), token_signature("Zverev, Alexander"))
        self.assertEqual(token_signature("Elmer Moller"), token_signature("Moller Elmer"))
        self.assertEqual(token_signature("A. Zverev"), "")


if __name__ == "__main__":
    unittest.main()
