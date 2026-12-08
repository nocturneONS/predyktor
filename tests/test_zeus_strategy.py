import unittest

from src.strategy_ledger import (
    _best_correct_score,
    _eligible_value,
    evaluate_zeus_decision,
)


def prediction(**overrides):
    value = {
        "id": 77,
        "canonical_event_id": "00000000-0000-0000-0000-000000000077",
        "player_a": "Player Alpha",
        "player_b": "Player Beta",
        "tour": "ATP",
        "best_of": 3,
        "model_favorite_side": "A",
        "market_favorite_side": "B",
        "model_probability_a": 0.60,
        "market_probability_a": 0.50,
    }
    value.update(overrides)
    return value


def market_rows(drop_providers=3, missing_refresh=False):
    rows = []
    for index, provider in enumerate(("sts", "betclic", "superbet", "lvbet")):
        drop = index < drop_providers
        for side, name, opening, updated in (
            ("A", "Player Alpha", 2.20, 2.00 if drop else 2.20),
            ("B", "Player Beta", 1.70, 1.75),
        ):
            first = None if missing_refresh and index == 3 else updated
            rows.append({
                "provider": provider,
                "provider_payload": {"home": "Player Alpha", "away": "Player Beta"},
                "market_id": 100 + index,
                "approved_market_kind": "match_winner",
                "market_name": "Zwycięzca meczu",
                "market_type_name": "match winner",
                "outcome_id": 1000 + index * 2 + (0 if side == "A" else 1),
                "outcome_name": name,
                "odds": updated,
                "display_status": "OPEN",
                "approved_selection": True,
                "opening_odds": opening,
                "opening_at": "2026-12-01T10:00:00+00:00",
                "first_update_odds": first,
                "first_update_at": "2026-12-01T11:00:00+00:00" if first is not None else None,
                "first_update_display_status": "OPEN" if first is not None else None,
                "first_update_approved_selection": True if first is not None else None,
            })
    return rows


class ZeusStrategyRulesTest(unittest.TestCase):
    def test_only_disagreeing_favorites_with_five_point_gap_are_eligible(self):
        self.assertTrue(_eligible_value(prediction()))
        self.assertFalse(_eligible_value(prediction(model_favorite_side="B")))
        self.assertFalse(_eligible_value(prediction(model_probability_a=0.54)))
        self.assertFalse(_eligible_value(prediction(market_probability_a=0.56)))

    def test_three_bookmaker_underdog_drops_switches_pick_to_underdog(self):
        result = evaluate_zeus_decision(prediction(), market_rows(drop_providers=3))
        self.assertEqual(result["status"], "published")
        self.assertEqual(result["selected_side"], "A")
        self.assertEqual(result["underdog_drop_count"], 3)
        self.assertEqual(result["decision_reason"], "underdog_drop_3plus")
        self.assertEqual(result["winner_pick"]["selection"], "Player Alpha WIN")

    def test_fewer_than_three_drops_keeps_market_favorite(self):
        result = evaluate_zeus_decision(prediction(), market_rows(drop_providers=2))
        self.assertEqual(result["selected_side"], "B")
        self.assertEqual(result["decision_reason"], "market_favorite_default")
        self.assertEqual(result["underdog_drop_count"], 2)

    def test_exact_five_percent_drop_counts_as_a_confirmed_drop(self):
        rows = market_rows(drop_providers=3)
        rows[0]["first_update_odds"] = 2.09
        result = evaluate_zeus_decision(prediction(), rows)
        self.assertEqual(result["underdog_drop_count"], 3)
        self.assertEqual(result["selected_side"], "A")

    def test_duplicate_winner_markets_do_not_double_count_a_bookmaker(self):
        rows = market_rows(drop_providers=4)
        duplicates = []
        for row in rows[:2]:
            duplicate = dict(row)
            duplicate["market_id"] = 999
            duplicate["outcome_id"] += 10000
            duplicates.append(duplicate)
        result = evaluate_zeus_decision(prediction(), rows + duplicates)
        self.assertEqual(result["underdog_drop_count"], 4)
        self.assertEqual(result["available_bookmakers"], 4)

    def test_waits_until_every_available_bookmaker_has_first_refresh(self):
        result = evaluate_zeus_decision(prediction(), market_rows(drop_providers=3, missing_refresh=True))
        self.assertEqual(result["status"], "waiting")
        self.assertEqual(result["available_bookmakers"], 4)
        self.assertEqual(result["ready_bookmakers"], 3)

    def test_correct_score_is_available_only_for_best_of_three(self):
        p = prediction()
        rows = [{
            "approved_market_kind": "correct_score",
            "outcome_name": "2:0",
            "provider_payload": {"home": "Player Alpha", "away": "Player Beta"},
            "provider": "sts",
            "market_id": 8,
            "outcome_id": 9,
            "odds": 2.8,
            "display_status": "OPEN",
            "approved_selection": True,
        }]
        self.assertEqual(_best_correct_score(rows, p, "A")["odds"], 2.8)
        self.assertIsNone(_best_correct_score(rows, prediction(best_of=5), "A"))

    def test_any_best_of_five_score_line_disables_exact_score_pick(self):
        p = prediction()
        rows = [{
            "approved_market_kind": "correct_score",
            "outcome_name": "2:0",
            "provider_payload": {"home": "Player Alpha", "away": "Player Beta"},
            "provider": "sts", "market_id": 8, "outcome_id": 9,
            "odds": 2.8, "display_status": "OPEN", "approved_selection": True,
        }, {
            "approved_market_kind": "correct_score",
            "outcome_name": "3:1",
            "provider_payload": {"home": "Player Alpha", "away": "Player Beta"},
            "provider": "sts", "market_id": 8, "outcome_id": 10,
            "odds": 4.5, "display_status": "OPEN", "approved_selection": True,
        }]
        self.assertIsNone(_best_correct_score(rows, p, "A"))


if __name__ == "__main__":
    unittest.main()
