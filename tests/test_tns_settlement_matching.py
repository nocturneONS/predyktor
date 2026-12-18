import unittest
from datetime import date, datetime, timezone

from src.settlement import find_match_candidates


class TNSArchiveSettlementMatchingTests(unittest.TestCase):
    def setUp(self):
        self.prediction = {
            "kickoff_utc": datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc),
            "player_a": "Lagutin Pavel",
            "player_b": "Perez Contri Sergi",
            "tourney_name": "Monastir 3 Challenger",
        }
        self.tns_result = {
            "match_date": date(2026, 12, 11),
            "tour": "CHALLENGER",
            "player_a": "Sergi Perez Contri",
            "player_b": "Pavel Lagutin",
            "winner_side": "B",
            "source": "TNS",
            "source_match_id": "TNS:m_test",
            "tournament": "Monastir 3",
            "tournament_slug": None,
        }

    def test_tns_matches_reversed_given_name_surname_order(self):
        candidates = find_match_candidates(self.prediction, [self.tns_result])
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["source_match_id"], "TNS:m_test")

    def test_tns_allows_three_day_postponement_but_rejects_four_days(self):
        within_window = {**self.tns_result, "match_date": date(2026, 12, 14)}
        outside_window = {**self.tns_result, "match_date": date(2026, 12, 15)}
        self.assertEqual(len(find_match_candidates(self.prediction, [within_window])), 1)
        self.assertEqual(find_match_candidates(self.prediction, [outside_window]), [])

    def test_tns_keeps_ambiguity_instead_of_choosing(self):
        duplicate = {**self.tns_result, "source_match_id": "TNS:m_duplicate"}
        candidates = find_match_candidates(self.prediction, [self.tns_result, duplicate])
        self.assertEqual(len(candidates), 2)

    def test_tdi_without_city_slug_matches_unique_player_pair(self):
        result = {**self.tns_result, "source": "TDI", "source_match_id": "TDI:legacy"}
        candidates = find_match_candidates(self.prediction, [result])
        self.assertEqual(len(candidates), 1)


if __name__ == "__main__":
    unittest.main()
