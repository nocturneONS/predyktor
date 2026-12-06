import unittest

from src.strategy_ledger import _strategy_quotes, candidate_for


class StrategyOddsTests(unittest.TestCase):
    def setUp(self):
        self.row = {
            "id": 7,
            "player_a": "Aliona Falei",
            "player_b": "Clara Burel",
            "model_favorite_side": "A",
            "market_favorite_side": "B",
            "model_probability_a": 0.58,
            "model_probability_b": 0.42,
            "market_probability_a": 0.48,
            "market_probability_b": 0.52,
            "best_of": 3,
            "odds_bookmaker": "sts",
            "provider_home_player_name": "Aliona Falei",
            "current_odds_a": 1.91,
            "current_status_a": "OPEN",
            "current_approved_a": True,
            "current_odds_b": 1.95,
            "current_status_b": "OPEN",
            "current_approved_b": True,
            "current_odds_updated_at": "2026-12-06T12:00:00+00:00",
            "strategy_markets": [
                {
                    "kind": "total_sets",
                    "specifiers": {"line": "2.5"},
                    "outcomes": [
                        {"outcome_name": "Powyżej 2.5", "odds": 2.15, "display_status": "OPEN", "approved_selection": True},
                        {"outcome_name": "Poniżej 2.5", "odds": 1.65, "display_status": "OPEN", "approved_selection": True},
                    ],
                },
                {
                    "kind": "correct_score",
                    "specifiers": {},
                    "outcomes": [
                        {"outcome_name": "2:0", "odds": 2.8, "display_status": "OPEN", "approved_selection": True},
                        {"outcome_name": "0:2", "odds": 3.2, "display_status": "OPEN", "approved_selection": True},
                    ],
                },
            ],
        }

    def test_strategy_quotes_use_the_locked_bookmaker(self):
        quotes = _strategy_quotes(self.row)
        self.assertEqual(quotes["hera"]["source"], "sts")
        self.assertEqual(quotes["hera"]["odds"], 1.91)
        self.assertEqual(quotes["hades"]["odds"], 2.15)
        self.assertEqual(quotes["zeus"]["selection"], "Aliona Falei 2:0")
        self.assertEqual(quotes["zeus"]["odds"], 2.8)

    def test_zeus_reverses_score_when_favorite_is_away(self):
        row = dict(self.row)
        row["model_favorite_side"] = "B"
        row["provider_home_player_name"] = "Aliona Falei"
        row["player_b"] = "Clara Burel"
        row["player_a"] = "Aliona Falei"
        quotes = _strategy_quotes(row)
        self.assertEqual(quotes["zeus"]["selection"], "Clara Burel 0:2")
        self.assertEqual(quotes["zeus"]["odds"], 3.2)

    def test_candidate_uses_current_quote_but_frozen_first_odds_gap(self):
        row = dict(self.row)
        row["strategy_odds"] = _strategy_quotes(row)
        candidate = candidate_for("hera", row)
        self.assertIsNotNone(candidate)
        self.assertEqual(candidate["odds"], 1.91)
        self.assertEqual(candidate["oddsSource"], "sts")
        self.assertAlmostEqual(candidate["edgeGap"], 0.10)

    def test_unapproved_or_suspended_derivative_quotes_are_ignored(self):
        row = dict(self.row)
        row["strategy_markets"][0]["outcomes"][0]["approved_selection"] = False
        row["strategy_markets"][1]["outcomes"][0]["display_status"] = "SUSPENDED"
        quotes = _strategy_quotes(row)
        self.assertNotIn("hades", quotes)
        self.assertNotIn("zeus", quotes)


if __name__ == "__main__":
    unittest.main()
