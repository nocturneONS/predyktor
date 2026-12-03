from decimal import Decimal
import unittest

from src.strategy_ledger import (
    STARTING_BANKROLL,
    STRATEGY_EFFECTIVE_FROM,
    _allocate_group,
    _candidate,
    _insert_bet,
    _stake_for,
    _refresh_pending_allocations,
    _won,
    _pending_allocation_payload,
)


def row(**overrides):
    value = {
        "provider_match_id": "fixture-1",
        "provider": "moviodds",
        "tour": "ATP",
        "best_of": 3,
        "betfan_odds": {
            "hades": {"odds": 2.45, "market": "sets_over_2_5", "selection": "Powyżej 2.5", "updated_at": "2026-12-03T08:00:00+00:00"},
            "zeus": {"odds": 1.95, "market": "exact_score_2_0", "selection": "2:0", "updated_at": "2026-12-03T08:00:00+00:00"},
            "hera": {"odds": 1.38, "market": "match_winner", "selection": "Player A", "updated_at": "2026-12-03T08:00:00+00:00"},
        },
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
        value = {"id": self.next_id, "losses": 0}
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

    def test_strategy_candidates_never_fall_back_without_betfan_quotes(self):
        self.assertIsNone(_candidate("hades", row(betfan_odds={})))
        self.assertIsNone(_candidate("zeus", row(betfan_odds={})))
        self.assertIsNone(_candidate("hera", row(betfan_odds={})))

    def test_zeus_and_hera_use_existing_edge_bands(self):
        zeus = row(model_probability_a=0.70, market_probability_a=0.50)
        self.assertIsNotNone(_candidate("zeus", zeus))
        self.assertIsNone(_candidate("hades", zeus))
        hera = row(model_favorite_side="A", odds_a=2.15, betfan_odds={
            "hera": {"odds": 2.15, "market": "match_winner", "selection": "Player A"}
        })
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

    def test_pending_allocation_export_includes_frontend_stake_contract(self):
        payload = _pending_allocation_payload({
            "stake": Decimal("400"),
            "odds": Decimal("2.3"),
            "progression_path_id": 17,
            "losses_before": 2,
        })
        self.assertEqual(payload, {
            "stake": 400.0,
            "odds": 2.3,
            "oddsSource": "legacy",
            "oddsUpdatedAt": None,
            "market": None,
            "selection": None,
            "pathId": 17,
            "losses": 2,
        })

    def test_strategy_outcomes(self):
        self.assertTrue(_won("hades", row(set_score_a=2, set_score_b=1)))
        self.assertTrue(_won("hades", row(best_of=5, set_score_a=3, set_score_b=1)))
        self.assertFalse(_won("hades", row(set_score_a=2, set_score_b=0)))
        self.assertTrue(_won("zeus", row(set_score_a=2, set_score_b=0)))
        self.assertFalse(_won("zeus", row(set_score_a=1, set_score_b=2)))
        self.assertFalse(_won("zeus", row(best_of=5, set_score_a=2, set_score_b=0)))
        self.assertTrue(_won("hera", row(model_favorite_side="A", set_score_a=2, set_score_b=1)))
        self.assertTrue(_won("hera", row(model_favorite_side="A", best_of=5, set_score_a=3, set_score_b=2, winner_side="A")))
        self.assertFalse(_won("hera", row(model_favorite_side="A", set_score_a=0, set_score_b=2)))


    def test_pending_bets_share_one_live_progression_path(self):
        cursor = FakeCursor()
        paths = {"hades": [], "hera": [{"id": 202, "losses": 0}]}
        rows = [
            row(id=77, provider_match_id="fixture-77", kickoff_utc="2026-12-01T13:00:00+00:00"),
            row(id=78, provider_match_id="fixture-78", kickoff_utc="2026-12-01T14:00:00+00:00"),
        ]
        _allocate_group(
            cursor, rows, set(), paths, set(), STRATEGY_EFFECTIVE_FROM, settled=False
        )
        hera_bets = [
            params for query, params in cursor.statements
            if "INSERT INTO strategy_bets" in query and params[3] == "hera"
        ]
        self.assertEqual(len(hera_bets), 2)
        self.assertEqual([params[13] for params in hera_bets], [Decimal("100"), Decimal("100")])
        self.assertEqual([params[14] for params in hera_bets], [202, 202])

    def test_refresh_reprices_future_pending_after_two_losses(self):
        class RepriceCursor:
            def __init__(self):
                self.calls = []
                self.responses = [
                    [{"strategy": "hera", "id": 202, "losses": 0}],
                    [],
                    [],
                    [{"won": False}, {"won": False}],
                ]
                self.rowcount = 3

            def execute(self, query, params=()):
                self.calls.append((query, params))

            def fetchall(self):
                return self.responses.pop(0)

            def fetchone(self):
                return {"id": 303}

        cursor = RepriceCursor()
        changed = _refresh_pending_allocations(cursor, STRATEGY_EFFECTIVE_FROM)
        self.assertEqual(changed["hera"], 3)
        path_update = next(
            params for query, params in cursor.calls
            if "UPDATE strategy_paths SET losses" in query
        )
        self.assertEqual(path_update, (2, 202))
        pending_update = next(
            params for query, params in cursor.calls
            if "UPDATE strategy_bets" in query and "SET stake=" in query and params[3] == "hera"
        )
        self.assertEqual(pending_update, (Decimal("400"), 202, 2, "hera", STRATEGY_EFFECTIVE_FROM))


if __name__ == "__main__":
    unittest.main()
