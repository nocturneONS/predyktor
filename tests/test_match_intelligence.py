import unittest
from datetime import date

from src.match_intelligence import _match_summary, _player_stats


class MatchIntelligenceTests(unittest.TestCase):
    def test_service_percentages_are_weighted_by_points(self):
        matches = [
            {
                "_day": date(2026, 12, 1), "_winner_id": "p1", "_loser_id": "p2",
                "w_svpt": "100", "w_1stIn": "60", "w_1stWon": "42", "w_2ndWon": "20",
            },
            {
                "_day": date(2026, 12, 5), "_winner_id": "p2", "_loser_id": "p1",
                "l_svpt": "50", "l_1stIn": "25", "l_1stWon": "15", "l_2ndWon": "10",
            },
        ]
        stats = _player_stats(matches, "p1", date(2026, 12, 10))
        self.assertEqual(stats["first_serve_in_pct_30d"], 56.7)
        self.assertEqual(stats["first_serve_points_won_pct_30d"], 67.1)
        self.assertEqual(stats["second_serve_points_won_pct_30d"], 46.2)
        self.assertEqual(stats["serve_sample_matches_30d"], 2)

    def test_court_time_uses_separate_seven_and_thirty_day_windows(self):
        matches = [
            {"_day": date(2026, 12, 4), "_winner_id": "p1", "_loser_id": "p2", "minutes": "120"},
            {"_day": date(2026, 11, 20), "_winner_id": "p2", "_loser_id": "p1", "minutes": "90"},
            {"_day": date(2026, 11, 1), "_winner_id": "p1", "_loser_id": "p3", "minutes": "180"},
        ]
        stats = _player_stats(matches, "p1", date(2026, 12, 10))
        self.assertEqual(stats["court_minutes_7d"], 120.0)
        self.assertEqual(stats["court_minutes_30d"], 210.0)
        self.assertEqual(stats["matches_7d"], 1)
        self.assertEqual(stats["matches_30d"], 2)

    def test_match_summary_identifies_result_and_opponent(self):
        match = {
            "_day": date(2026, 12, 8), "_winner_id": "p1", "_loser_id": "p2",
            "_winner_name": "Player One", "_loser_name": "Player Two",
            "score": "6-4 6-2", "tourney_name": "Example Open", "surface": "Hard",
        }
        summary = _match_summary(match, "p2")
        self.assertEqual(summary["opponent"], "Player One")
        self.assertEqual(summary["result"], "L")
        self.assertEqual(summary["score"], "4-6 2-6")
        self.assertEqual(summary["tournament"], "Example Open")
        self.assertEqual(summary["surface"], "Hard")


if __name__ == "__main__":
    unittest.main()
