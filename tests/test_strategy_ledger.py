from decimal import Decimal
import unittest

from src.strategy_ledger import (
    STARTING_BANKROLL,
    STRATEGY_EFFECTIVE_FROM,
    _allocate_group,
    _candidate,
    _insert_bet,
    _stake_for,
    _won,
)


def row(**overrides):
    value = {
        "provider_match_id": "fixture-1",
        "provider": "moviodds",
        "tour": "ATP",
        "kickoff_utc": "2026-11-30T12:00:00+00:00",
        "player_a": "Player A",
        "player_b": "Player B",
        "model_favorite_side": "A",
        "market_favorite_side": "B",
        "model_probability_a": 0.60,
        "market_probability_a": 0.50,
        "odds_a": 2.20,
        "odds_b": 1.80,
        "market_analysis": {"is_value": True},
        "set_score_a": 2,
        "set_score_b": 1,
    }
    value.update(overrides)
    return value


class FakeCursor:
    def __init__(self):
        self.statements = []
        self.next_id = 1

    def execute(self, query, params=()):
        if query.count("%s") != len(params):
            raise AssertionError(f"SQL placeholders {query.count('%s')} != parameters {len(params)}")
        self.statements.append((query, params))

    def fetchone(self):
        value = {"id": self.next_id}
        self.next_id += 1
        return value

    def fetchall(self):
        return []


class StrategyLedgerRulesTest(unittest.TestCase):
    def test_each_strategy_starts_with_independent_bankroll_and_reset_cutoff(self):
        self.assertEqual(STARTING_BANKROLL, Decimal("1000.00"))
        self.assertEqual(STRATEGY_EFFECTIVE_FROM.isoformat(), "2026-11-30T23:00:00+00:00")

    def test_progression_does_not_capitalize_profit(self):
        self.assertEqual(_stake_for("hades", 0), Decimal("100"))
        self.assertEqual(_stake_for("hades", 1), Decimal("200"))
        self.assertEqual(_stake_for("hades", 2), Decimal("400"))
        self.assertEqual(_stake_for("hera", 0), Decimal("100"))
        self.assertEqual(_stake_for("hera", 1), Decimal("200"))
        self.assertEqual(_stake_for("hera", 3), Decimal("800"))
        self.assertEqual(_stake_for("hades", 10), Decimal("102400"))
        self.assertEqual(_stake_for("hera", 100), Decimal("126765060022822940149670320537600"))
        self.assertEqual(_stake_for("zeus", 8), Decimal("50"))

    def test_hades_qualification_and_historical_value_gate(self):
        self.assertIsNotNone(_candidate("hades", row(), historical=True))
        self.assertIsNone(_candidate("hades", row(market_analysis={"is_value": False}), historical=True))
        self.assertIsNone(_candidate("hades", row(model_favorite_side="B", market_favorite_side="B")))

    def test_zeus_and_hera_use_existing_edge_bands(self):
        zeus = row(model_probability_a=0.70, market_probability_a=0.50)
        self.assertIsNotNone(_candidate("zeus", zeus))
        self.assertIsNone(_candidate("hades", zeus))
        hera = row(model_favorite_side="A", odds_a=2.15)
        self.assertEqual(_candidate("hera", hera)["odds"], Decimal("2.15"))

    def test_bet_insert_sql_parameter_count(self):
        candidate = _candidate("hades", row())
        candidate["stake"] = Decimal("100")
        self.assertTrue(_insert_bet(
            FakeCursor(), candidate, status="pending",
            path={"id": 7, "losses": 0}, losses_before=0,
        ))

    def test_hades_and_hera_progress_independently_without_stake_cap(self):
        cursor = FakeCursor()
        paths = {
            "hades": [{"id": 101, "losses": 10}],
            "hera": [{"id": 202, "losses": 8}],
        }
        _allocate_group(
            cursor,
            [row(id=77, kickoff_utc="2026-12-01T10:00:00+00:00")],
            set(),
            paths,
            set(),
            STRATEGY_EFFECTIVE_FROM,
            settled=False,
        )

        bets = [
            params for query, params in cursor.statements
            if "INSERT INTO strategy_bets" in query
        ]
        self.assertEqual(len(bets), 2)
        by_strategy = {params[3]: params for params in bets}
        self.assertEqual(by_strategy["hades"][13], Decimal("102400"))
        self.assertEqual(by_strategy["hades"][14], 101)
        self.assertEqual(by_strategy["hera"][13], Decimal("25600"))
        self.assertEqual(by_strategy["hera"][14], 202)

    def test_strategy_outcomes(self):
        self.assertTrue(_won("hades", row(set_score_a=2, set_score_b=1)))
        self.assertFalse(_won("hades", row(set_score_a=2, set_score_b=0)))
        self.assertTrue(_won("zeus", row(set_score_a=2, set_score_b=0)))
        self.assertFalse(_won("zeus", row(set_score_a=1, set_score_b=2)))
        self.assertTrue(_won("hera", row(model_favorite_side="A", set_score_a=2, set_score_b=1)))
        self.assertFalse(_won("hera", row(model_favorite_side="A", set_score_a=0, set_score_b=2)))


if __name__ == "__main__":
    unittest.main()
