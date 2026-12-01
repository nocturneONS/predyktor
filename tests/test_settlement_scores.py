import unittest

from src.pipeline import is_completed_bo3_score, is_void_result, parse_tennis_score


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

    def test_retirement_is_void(self):
        self.assertTrue(is_void_result({"status": "Retired"}, "6-4, 2-1"))

    def test_walkover_is_void(self):
        self.assertTrue(is_void_result({"status": "Walkover"}, ""))


if __name__ == "__main__":
    unittest.main()
