import unittest

from src.user_coupons import calculate_coupon_outcome, classify_coupon_leg_result


class UserCouponSettlementTests(unittest.TestCase):
    def test_wta_final_result_with_complete_score_settles_exact_selection(self):
        prediction = {"player_a": "Player One", "player_b": "Player Two"}
        official = {
            "player_a": "Player Two", "player_b": "Player One",
            "winner_side": "A", "winner_name": "Player Two",
            "source_status": "F", "result_type": "regular",
            "set_score_a": 2, "set_score_b": 1,
        }
        self.assertEqual(classify_coupon_leg_result(prediction, official, "B")[0], "won")

    def test_incomplete_regular_score_is_not_settled(self):
        prediction = {"player_a": "Player One", "player_b": "Player Two"}
        official = {
            "player_a": "Player One", "player_b": "Player Two",
            "winner_side": "A", "source_status": "final",
            "result_type": "regular", "set_score_a": 1, "set_score_b": 1,
        }
        self.assertIsNone(classify_coupon_leg_result(prediction, official, "A"))

    def test_official_walkover_is_void_without_score(self):
        prediction = {"player_a": "Player One", "player_b": "Player Two"}
        official = {
            "player_a": "Player One", "player_b": "Player Two",
            "winner_side": "A", "source_status": "final",
            "result_type": "walkover", "set_score_a": None, "set_score_b": None,
        }
        self.assertEqual(classify_coupon_leg_result(prediction, official, "A")[0], "void")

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

    def test_scoped_coupon_settlement_filters_legs_and_rollup_to_selected_events(self):
        from src.user_coupons import settle_user_coupons

        event_id = "9016c0ac-4aef-4bee-ba20-094febd69cf7"

        class Cursor:
            rowcount = 0
            def __init__(self, calls): self.calls = calls
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def execute(self, query, params=()):
                self.calls.append((query, params))
            def fetchall(self): return []

        class Connection:
            def __init__(self): self.calls = []
            def cursor(self): return Cursor(self.calls)

        conn = Connection()
        report = settle_user_coupons(conn, official_results=[], event_ids=[event_id])

        self.assertEqual(report["checked"], 0)
        self.assertEqual(len(conn.calls), 2)
        leg_query, leg_params = conn.calls[0]
        coupon_query, coupon_params = conn.calls[1]
        self.assertIn("e.id = ANY(%s::uuid[])", leg_query)
        self.assertIn("l2.event_id=ANY(%s::uuid[])", coupon_query)
        self.assertNotIn("{", coupon_query)
        self.assertEqual(leg_params, ([event_id],))
        self.assertEqual(coupon_params, ([event_id],))

    def test_pending_coupon_has_no_final_payout(self):
        result = calculate_coupon_outcome([
            {"result_status": "won", "odds": 2.0},
            {"result_status": "pending", "odds": 2.0},
        ], 2)
        self.assertEqual(result, {"status": "pending", "payout": None, "profit": None})


if __name__ == "__main__":
    unittest.main()
