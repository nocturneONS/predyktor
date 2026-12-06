import unittest

from src.strategy_ledger import candidate_for, generate_strategy_picks


def row(**overrides):
    value = {
        "id": 77,
        "provider_match_id": "fixture-1",
        "tour": "ATP",
        "best_of": 3,
        "player_a": "Player A",
        "player_b": "Player B",
        "model_favorite_side": "A",
        "market_favorite_side": "B",
        "model_probability_a": 0.60,
        "model_probability_b": 0.40,
        "market_probability_a": 0.50,
        "market_probability_b": 0.50,
        "strategy_odds": {
            "hades": {"odds": 2.45, "market": "sets_over_2_5", "selection": "Powyżej 2.5", "updated_at": "2026-12-03T08:00:00+00:00", "source": "sts"},
            "zeus": {"odds": 1.95, "market": "exact_score_2_0", "selection": "2:0", "updated_at": "2026-12-03T08:00:00+00:00"},
            "hera": {"odds": 1.38, "market": "match_winner", "selection": "Player A", "updated_at": "2026-12-03T08:00:00+00:00"},
        },
    }
    value.update(overrides)
    return value


class StrategyPickRulesTest(unittest.TestCase):
    def test_hades_keeps_original_edge_band_and_requires_betfan_quote(self):
        self.assertIsNotNone(candidate_for("hades", row()))
        self.assertIsNone(candidate_for("hades", row(model_probability_a=0.65)))
        self.assertIsNone(candidate_for("hades", row(strategy_odds={})))
        self.assertIsNone(candidate_for("hades", row(model_favorite_side="B", market_favorite_side="B")))

    def test_zeus_keeps_original_edge_band_and_only_bo3(self):
        zeus = row(model_probability_a=0.70, model_probability_b=0.30)
        self.assertIsNotNone(candidate_for("zeus", zeus))
        self.assertIsNone(candidate_for("zeus", row(best_of=5, model_probability_a=0.70, model_probability_b=0.30)))
        self.assertIsNone(candidate_for("zeus", row(model_probability_a=0.60)))

    def test_hera_keeps_original_edge_band_and_requires_quote(self):
        self.assertIsNotNone(candidate_for("hera", row()))
        self.assertIsNone(candidate_for("hera", row(model_probability_a=0.80, model_probability_b=0.20)))
        self.assertIsNone(candidate_for("hera", row(strategy_odds={})))

    def test_picks_have_odds_but_never_stakes_or_bankroll_fields(self):
        result = generate_strategy_picks([row()])
        picks = result["allocations"]["77"]
        self.assertEqual(set(picks), {"hades", "hera"})
        self.assertEqual(picks["hades"]["odds"], 2.45)
        self.assertEqual(picks["hera"]["odds"], 1.38)
        for pick in picks.values():
            self.assertNotIn("stake", pick)
            self.assertNotIn("bankroll", pick)
            self.assertNotIn("pathId", pick)
            self.assertNotIn("losses", pick)

    def test_mto_excludes_both_players_from_all_strategy_picks(self):
        self.assertEqual(generate_strategy_picks([row()], {"Player A": 2})["allocations"], {})
        self.assertEqual(generate_strategy_picks([row()], {"player b": 1})["allocations"], {})

    def test_zeus_qualification_does_not_depend_on_any_settlement_result(self):
        result = generate_strategy_picks([
            row(model_probability_a=0.70, model_probability_b=0.30, set_score_a=0, set_score_b=2)
        ])
        self.assertIn("zeus", result["allocations"]["77"])


if __name__ == "__main__":
    unittest.main()
