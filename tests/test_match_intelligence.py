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

    def test_service_and_return_games_lifetime_and_last_five(self):
        def m(day, win, svg_w, faced_w, saved_w, svg_l, faced_l, saved_l, minutes):
            return {"_day": day, "_winner_id": "p1" if win else "p2", "_loser_id": "p2" if win else "p1",
                    "w_SvGms": str(svg_w), "w_bpFaced": str(faced_w), "w_bpSaved": str(saved_w),
                    "l_SvGms": str(svg_l), "l_bpFaced": str(faced_l), "l_bpSaved": str(saved_l), "minutes": str(minutes)}
        # 6 meczów: najstarszy (2020) wypada z „last 5”, ale liczy się w „lifetime”.
        matches = [m(date(2020, 1, 6), True, 10, 0, 0, 10, 10, 0, 100)]
        matches += [m(date(2026, 11, d), True, 10, 2, 1, 10, 4, 2, 60) for d in (1, 2, 3, 4, 5)]
        stats = _player_stats(matches, "p1", date(2026, 12, 10))
        # last 5: serwis 45/50 = 90%, return 10/50 = 20%; lifetime: 55/60, 20/60
        self.assertEqual(stats["service_games_won_pct_last5"], 90.0)
        self.assertEqual(stats["return_games_won_pct_last5"], 20.0)
        self.assertEqual(stats["service_games_won_pct_lifetime"], 91.7)
        self.assertEqual(stats["return_games_won_pct_lifetime"], 33.3)
        self.assertEqual(stats["games_sample_matches_last5"], 5)
        # breakpointy: last 5: wykorzystane 10 z 20, obronione 5 z 10; lifetime: 20 z 30, 5 z 10
        self.assertEqual((stats["bp_converted_last5"], stats["bp_chances_last5"], stats["bp_converted_pct_last5"]), (10, 20, 50.0))
        self.assertEqual((stats["bp_saved_last5"], stats["bp_faced_last5"], stats["bp_saved_pct_last5"]), (5, 10, 50.0))
        self.assertEqual((stats["bp_converted_lifetime"], stats["bp_chances_lifetime"], stats["bp_converted_pct_lifetime"]), (20, 30, 66.7))
        self.assertEqual(stats["bp_saved_pct_lifetime"], 50.0)
        self.assertEqual(stats["minutes_last5"], 300.0)

    def test_same_metrics_split_by_surface(self):
        def m(day, surface, faced_w, minutes):
            return {"_day": day, "_winner_id": "p1", "_loser_id": "p2", "surface": surface,
                    "w_SvGms": "10", "w_bpFaced": str(faced_w), "w_bpSaved": "0",
                    "l_SvGms": "10", "l_bpFaced": "3", "l_bpSaved": "0", "minutes": str(minutes)}
        matches = [m(date(2026, 11, 1), "Hard", 1, 80), m(date(2026, 11, 2), "Clay", 4, 120), m(date(2026, 11, 3), "Hard", 3, 90)]
        stats = _player_stats(matches, "p1", date(2026, 12, 10))
        self.assertEqual(stats["by_surface"]["Hard"]["service_games_won_pct_lifetime"], 80.0)
        self.assertEqual(stats["by_surface"]["Clay"]["service_games_won_pct_lifetime"], 60.0)
        self.assertEqual(stats["by_surface"]["Clay"]["minutes_last5"], 120.0)
        self.assertIsNone(stats["by_surface"]["Grass"]["service_games_won_pct_lifetime"])
        self.assertEqual(stats["service_games_won_pct_lifetime"], 73.3)

    def test_games_skip_rows_without_statistics(self):
        matches = [{"_day": date(2026, 12, 1), "_winner_id": "p1", "_loser_id": "p2", "minutes": ""}]
        stats = _player_stats(matches, "p1", date(2026, 12, 10))
        self.assertIsNone(stats["service_games_won_pct_lifetime"])
        self.assertIsNone(stats["minutes_last5"])
        self.assertEqual(stats["games_sample_matches_lifetime"], 0)
        self.assertIsNone(stats["bp_converted_pct_lifetime"])
        self.assertIsNone(stats["bp_saved_pct_last5"])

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
