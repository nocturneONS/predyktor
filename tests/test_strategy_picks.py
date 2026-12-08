import unittest

from src.strategy_ledger import _eligible_value, evaluate_zeus_decision


class ZeusStrategySmokeTest(unittest.TestCase):
    def test_strategy_requires_value_disagreement(self):
        prediction = {
            "player_a": "Player Alpha",
            "player_b": "Player Beta",
            "model_favorite_side": "A",
            "market_favorite_side": "B",
            "model_probability_a": 0.58,
            "market_probability_a": 0.50,
        }
        self.assertTrue(_eligible_value(prediction))
        self.assertEqual(evaluate_zeus_decision(prediction, [])["status"], "waiting")


if __name__ == "__main__":
    unittest.main()
