import unittest

from src.user_coupons import calculate_coupon_outcome


class UserCouponSettlementTests(unittest.TestCase):
    def test_single_winner_returns_stake_times_odds(self):
        result = calculate_coupon_outcome([{"result_status": "won", "odds": 2.4}], 1)
        self.assertEqual(result, {"status": "won", "payout": 2.4, "profit": 1.4})

    def test_ako_loss_is_final_even_when_other_leg_is_pending(self):
        result = calculate_coupon_outcome([
            {"result_status": "lost", "odds": 1.8},
            {"result_status": "pending", "odds": 2.0},
        ], 3)
        self.assertEqual(result, {"status": "lost", "payout": 0.0, "profit": -3.0})

    def test_void_leg_is_removed_from_accumulator_odds(self):
        result = calculate_coupon_outcome([
            {"result_status": "won", "odds": 2.0},
            {"result_status": "void", "odds": 1.7},
        ], 0.5)
        self.assertEqual(result, {"status": "won", "payout": 1.0, "profit": 0.5})

    def test_all_void_returns_stake(self):
        result = calculate_coupon_outcome([
            {"result_status": "void", "odds": 1.8},
            {"result_status": "void", "odds": 2.2},
        ], 5)
        self.assertEqual(result, {"status": "void", "payout": 5.0, "profit": 0.0})

    def test_pending_coupon_has_no_final_payout(self):
        result = calculate_coupon_outcome([
            {"result_status": "won", "odds": 2.0},
            {"result_status": "pending", "odds": 2.0},
        ], 2)
        self.assertEqual(result, {"status": "pending", "payout": None, "profit": None})


if __name__ == "__main__":
    unittest.main()
