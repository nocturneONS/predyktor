import unittest
from datetime import datetime, timedelta, timezone

from src.pipeline import (
    is_completed_bo3_score, is_completed_match_score, is_void_result,
    parse_tennis_score, should_delete_prediction,
)


class SettlementScoreTests(unittest.TestCase):
    def test_completed_straight_sets_score(self):
        self.assertEqual(parse_tennis_score("6-4, 6-3"), (2, 0))
        self.assertTrue(is_completed_bo3_score(2, 0))

    def test_completed_three_set_score(self):
        self.assertEqual(parse_tennis_score("6-4, 4-6, 6-2"), (2, 1))
        self.assertTrue(is_completed_bo3_score(2, 1))

    def test_incomplete_retirement_score_is_not_regular(self):
        self.assertIsNone(parse_tennis_score("7-5, 6-7, 0-2"))
        self.assertFalse(is_completed_bo3_score(1, 1))

    def test_completed_best_of_five_score(self):
        parsed = parse_tennis_score("6-4, 4-6, 6-3, 3-6, 6-2")
        self.assertEqual(parsed, (3, 2))
        self.assertTrue(is_completed_match_score(*parsed, best_of=5))
        self.assertFalse(is_completed_match_score(2, 2, best_of=5))
        self.assertFalse(is_completed_match_score(2, 0, best_of=5))

    def test_retirement_is_void(self):
        self.assertTrue(is_void_result({"status": "Retired"}, "6-4, 2-1"))

    def test_walkover_is_void(self):
        self.assertTrue(is_void_result({"status": "Walkover"}, ""))

    def test_void_status_variants_are_recognized(self):
        for status in ("W/O", "Walk-over", "Ret.", "Retirement", "Abandoned", "Defaulted"):
            with self.subTest(status=status):
                self.assertTrue(is_void_result({"status": status}, ""))

    def test_void_prediction_is_retained_for_30_days(self):
        now = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
        row = {
            "status": "void", "result_type": "walkover", "best_of": 3,
            "kickoff_utc": now - timedelta(days=29),
        }
        self.assertFalse(should_delete_prediction(row, now))
        row["kickoff_utc"] = now - timedelta(days=31)
        self.assertTrue(should_delete_prediction(row, now))

    def test_pending_and_unresolved_expire_after_14_days(self):
        now = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
        for status in ("pending", "unresolved"):
            with self.subTest(status=status):
                row = {
                    "status": status, "result_type": None, "best_of": 3,
                    "kickoff_utc": now - timedelta(days=15),
                }
                self.assertTrue(should_delete_prediction(row, now))

    def test_incomplete_settled_result_expires_after_14_days(self):
        now = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
        row = {
            "status": "settled", "result_type": "regular", "best_of": 3,
            "set_score_a": 1, "set_score_b": 1,
            "kickoff_utc": now - timedelta(days=15),
        }
        self.assertTrue(should_delete_prediction(row, now))

    def test_completed_regular_results_are_retained(self):
        now = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
        for best_of, score in ((3, (2, 1)), (5, (3, 2))):
            with self.subTest(best_of=best_of):
                row = {
                    "status": "settled", "result_type": "regular", "best_of": best_of,
                    "set_score_a": score[0], "set_score_b": score[1],
                    "kickoff_utc": now - timedelta(days=30),
                }
                self.assertFalse(should_delete_prediction(row, now))

    def test_non_expired_incomplete_result_is_kept_temporarily(self):
        now = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
        row = {
            "status": "pending", "result_type": None, "best_of": 3,
            "kickoff_utc": now - timedelta(days=13, hours=23),
        }
        self.assertFalse(should_delete_prediction(row, now))

    def test_exactly_14_days_is_not_expired_but_anything_older_is(self):
        now = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
        row = {
            "status": "unresolved", "result_type": None, "best_of": 3,
            "kickoff_utc": now - timedelta(days=14),
        }
        self.assertFalse(should_delete_prediction(row, now))
        row["kickoff_utc"] -= timedelta(seconds=1)
        self.assertTrue(should_delete_prediction(row, now))


if __name__ == "__main__":
    unittest.main()
