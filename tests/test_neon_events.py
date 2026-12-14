import unittest
from pathlib import Path

from src.neon_events import classification_league, is_full_player_name, select_first_odds
from src.pipeline import classify_match


def outcome(outcome_id, name, first, current, *, status="OPEN", approved=True, raw=None):
    return {
        "outcome_id": outcome_id,
        "outcome_name": name,
        "first_odds": first,
        "current_odds": current,
        "first_observed_at": "2026-12-06T10:00:00+00:00",
        "display_status": status,
        "approved_selection": approved,
        "raw_payload": raw or {},
    }


def sts_provider(first_a=2.2, first_b=1.7, complete=True):
    outcomes = [
        outcome(101, "Novak Djokovic", first_a, 1.8),
    ]
    if complete:
        outcomes.append(outcome(102, "Carlos Alcaraz", first_b, 2.1))
    return {
        "provider_link_id": 11,
        "provider_event_id": "sts-1",
        "markets": [{
            "market_id": 501,
            "market_type_id": "259",
            "market_name": "Zwycięzca meczu",
            "approved_market_kind": "match_winner",
            "outcomes": outcomes,
        }],
    }


def efortuna_provider(first_a=2.5, first_b=1.6):
    return {
        "provider_link_id": 22,
        "provider_event_id": "ufo:match:1",
        "provider_player_a_id": "ufo:player-a",
        "provider_player_b_id": "ufo:player-b",
        "provider_payload": {
            "participants": [
                {"id": "ufo:player-a", "type": "HOME", "name": "Djokovic N."},
                {"id": "ufo:player-b", "type": "AWAY", "name": "Alcaraz C."},
            ]
        },
        "markets": [{
            "market_id": 601,
            "market_type_id": "ufo:mtyp:0x-01",
            "market_name": "Zwycięzca meczu (krecz=zwrot)",
            "approved_market_kind": "match_winner",
            "outcomes": [
                outcome(201, "1", first_a, 1.3, raw={"optionTypeId": "ufo:otyp:0x-03", "longName": "Djokovic N."}),
                outcome(202, "2", first_b, 3.4, raw={"optionTypeId": "ufo:otyp:0x-04", "longName": "Alcaraz C."}),
            ],
        }, {
            "market_id": 602,
            "market_type_id": "ufo:mtyp:0x-3t",
            "market_name": "Zwycięzca meczu (zwrot jeżeli przegra 1:2 w setach)",
            "approved_market_kind": "match_winner",
            "outcomes": [
                outcome(203, "1", 1.2, 1.2, raw={"optionTypeId": "ufo:otyp:0x-dp"}),
                outcome(204, "2", 4.5, 4.5, raw={"optionTypeId": "ufo:otyp:0x-dq"}),
            ],
        }],
    }


def event_with_providers(providers, player_a="Novak Djokovic", player_b="Carlos Alcaraz"):
    return {
        "player_a": player_a,
        "player_b": player_b,
        "providers": providers,
    }


class FirstOddsProviderIdentityRegressionTests(unittest.TestCase):
    def test_betclic_reversed_first_last_name_order_is_resolved(self):
        event = event_with_providers({
            "betclic": {
                "provider_link_id": 33,
                "provider_event_id": "1305070690897920",
                "markets": [{
                    "market_id": 701,
                    "market_type_id": "match_winner",
                    "market_name": "Zwycięzca meczu",
                    "approved_market_kind": "match_winner",
                    "outcomes": [
                        outcome(301, "Ivan Ivanov", 2.16, 2.16, status="active"),
                        outcome(302, "Milos Karol", 1.57, 1.62, status="active"),
                    ],
                }],
            },
        }, player_a="Ivanov Ivan", player_b="Karol Milos")
        selected = select_first_odds(event)
        self.assertIsNotNone(selected)
        self.assertEqual(selected["bookmaker"], "betclic")
        self.assertEqual((selected["odds_a"], selected["odds_b"]), (2.16, 1.57))
        self.assertEqual((selected["outcome_id_a"], selected["outcome_id_b"]), (301, 302))

    def test_sts_reversed_order_names_are_resolved(self):
        event = event_with_providers({
            "sts": {
                "provider_link_id": 11,
                "provider_event_id": "f3903763",
                "provider_payload": {
                    "A": {"n": "Karol Milos"},
                    "H": {"n": "Ivanov Ivan"},
                },
                "markets": [{
                    "market_id": 56975,
                    "market_type_id": "259",
                    "market_name": "Zwycięzca meczu",
                    "approved_market_kind": "match_winner",
                    "outcomes": [
                        outcome(401, "Ivan Ivanov", 2.25, 2.20, status="1"),
                        outcome(402, "Karol Milos", 1.55, 1.60, status="1"),
                    ],
                }],
            },
        }, player_a="Ivanov Ivan", player_b="Karol Milos")
        selected = select_first_odds(event)
        self.assertIsNotNone(selected)
        self.assertEqual(selected["bookmaker"], "sts")
        self.assertEqual((selected["outcome_id_a"], selected["outcome_id_b"]), (401, 402))

    def test_three_token_name_requires_exact_token_set(self):
        self.assertTrue(is_full_player_name("Roberto Carballes Baena"))
        self.assertFalse(is_full_player_name("Karim Bennani A."))


class TournamentClassificationTests(unittest.TestCase):
    def test_country_competition_label_uses_atp_challenger_tournament_name(self):
        event = {
            "competition_label": "Brazylia",
            "tournament_name": "ATP Challenger Rio de Janeiro - korty ziemne",
        }
        league = classification_league(event)
        self.assertIn("Brazylia", league)
        self.assertIn("ATP Challenger", league)
        self.assertEqual(
            classify_match({"league": league, "home": "Player One", "away": "Player Two"}),
            ("CHALLENGER", "ATP_CHALLENGER"),
        )

    def test_country_competition_label_uses_wta_tournament_name(self):
        event = {
            "competition_label": "Niemcy",
            "tournament_name": "WTA 125 Karlsruhe",
        }
        self.assertEqual(
            classify_match({
                "league": classification_league(event),
                "home": "Player One",
                "away": "Player Two",
            }),
            ("WTA", "WTA_TOUR"),
        )


    def test_legacy_wta_challenger_label_is_wta_not_atp_challenger(self):
        event = {
            "competition_label": "CHALLENGER",
            "tournament_name": "Limoges WTA Challenger",
        }
        self.assertEqual(
            classify_match({
                "league": classification_league(event),
                "home": "Player One",
                "away": "Player Two",
            }),
            ("WTA", "WTA_TOUR"),
        )

    def test_provider_wta_125_metadata_overrides_generic_challenger_label(self):
        event = {
            "competition_label": "CHALLENGER",
            "tournament_name": "Limoges",
            "providers": {
                "efortuna": {
                    "provider_payload": {
                        "categorySeoName": "wta-125-x",
                        "tournamentSeoName": "k-wta-limoges-singiel",
                    }
                },
                "betfan": {
                    "provider_payload": {
                        "category_name": "WTA_125",
                        "parentName": "WTA 125K",
                    }
                },
            },
        }
        league = classification_league(event)
        self.assertIn("wta-125-x", league)
        self.assertIn("WTA 125K", league)
        self.assertEqual(
            classify_match({
                "league": league,
                "home": "Player One",
                "away": "Player Two",
            }),
            ("WTA", "WTA_TOUR"),
        )

    def test_wta_125_underscore_category_is_classified_as_wta(self):
        event = {
            "competition_label": "WTA_125",
            "tournament_name": "Limoges",
        }
        self.assertEqual(
            classify_match({
                "league": classification_league(event),
                "home": "Player One",
                "away": "Player Two",
            }),
            ("WTA", "WTA_TOUR"),
        )

    def test_archive_identity_bridge_uses_provider_wta_metadata(self):
        source = (Path(__file__).resolve().parents[1] / "src" / "pipeline.py").read_text(encoding="utf-8")
        self.assertIn("categorySeoName", source)
        self.assertIn("tournamentSeoName", source)
        self.assertIn("category_name", source)
        self.assertIn("AS model_tour", source)
        self.assertIn("tour=EXCLUDED.tour", source)


class FirstOddsSelectionTests(unittest.TestCase):
    def test_priority_uses_complete_sts_pair(self):
        selected = select_first_odds(event_with_providers({
            "sts": sts_provider(2.2, 1.7),
            "efortuna": efortuna_provider(2.5, 1.6),
        }))
        self.assertEqual(selected["bookmaker"], "sts")
        self.assertEqual((selected["odds_a"], selected["odds_b"]), (2.2, 1.7))

    def test_incomplete_sts_falls_back_to_complete_efortuna_pair(self):
        selected = select_first_odds(event_with_providers({
            "sts": sts_provider(9.9, 1.7, complete=False),
            "efortuna": efortuna_provider(2.5, 1.6),
        }))
        self.assertEqual(selected["bookmaker"], "efortuna")
        self.assertEqual((selected["odds_a"], selected["odds_b"]), (2.5, 1.6))
        self.assertEqual((selected["outcome_id_a"], selected["outcome_id_b"]), (201, 202))

    def test_first_odds_are_used_not_current_odds(self):
        selected = select_first_odds(event_with_providers({
            "efortuna": efortuna_provider(2.5, 1.6),
        }))
        self.assertEqual((selected["odds_a"], selected["odds_b"]), (2.5, 1.6))
        self.assertNotEqual(selected["odds_a"], 1.3)
        self.assertNotEqual(selected["odds_b"], 3.4)

    def test_conditional_efortuna_winner_market_is_not_used(self):
        provider = efortuna_provider()
        provider["markets"] = [provider["markets"][1]]
        selected = select_first_odds(event_with_providers({"efortuna": provider}))
        self.assertIsNone(selected)

    def test_never_mixes_one_outcome_from_each_bookmaker(self):
        sts = sts_provider(2.2, 1.7, complete=False)
        efortuna = efortuna_provider(2.5, 1.6)
        selected = select_first_odds(event_with_providers({
            "sts": sts,
            "efortuna": efortuna,
        }))
        self.assertEqual(selected["bookmaker"], "efortuna")
        self.assertEqual((selected["odds_a"], selected["odds_b"]), (2.5, 1.6))

    def test_abbreviated_names_are_rejected(self):
        self.assertTrue(is_full_player_name("Alberto Barroso Campos"))
        self.assertFalse(is_full_player_name("Barroso Campos A."))
        self.assertFalse(is_full_player_name("A. Smith"))

    def test_missing_first_snapshot_invalidates_pair(self):
        provider = efortuna_provider()
        provider["markets"][0]["outcomes"][1]["first_odds"] = None
        selected = select_first_odds(event_with_providers({"efortuna": provider}))
        self.assertIsNone(selected)

    def test_reversed_two_token_betclic_names_match_canonical_order(self):
        selected = select_first_odds(event_with_providers({
            "betclic": {
                "provider_link_id": 33,
                "provider_event_id": "betclic-1",
                "provider_payload": {"home": "Ivan Ivanov", "away": "Milos Karol"},
                "markets": [{
                    "market_id": 701,
                    "market_type_id": "match_winner",
                    "market_name": "Zwycięzca meczu",
                    "approved_market_kind": "match_winner",
                    "outcomes": [
                        outcome(301, "Ivan Ivanov", 2.16, 2.16, status="active", raw={"name":"Ivan Ivanov"}),
                        outcome(302, "Milos Karol", 1.57, 1.62, status="active", raw={"name":"Milos Karol"}),
                    ],
                }],
            },
        }, player_a="Ivanov Ivan", player_b="Karol Milos"))
        self.assertIsNotNone(selected)
        self.assertEqual(selected["bookmaker"], "betclic")
        self.assertEqual((selected["odds_a"], selected["odds_b"]), (2.16, 1.57))
        self.assertEqual((selected["outcome_id_a"], selected["outcome_id_b"]), (301, 302))

    def test_three_token_name_requires_exact_token_set(self):
        self.assertTrue(is_full_player_name("Roberto Carballes Baena"))
        self.assertFalse(is_full_player_name("Karim Bennani A."))


    def test_betclic_provider_payload_resolves_numeric_selections(self):
        selected = select_first_odds(event_with_providers({
            "betclic": {
                "provider_link_id": 33,
                "provider_event_id": "1305070690897920",
                "provider_payload": {"home": "Ivan Ivanov", "away": "Milos Karol"},
                "markets": [{
                    "market_id": 703,
                    "market_type_id": "match_winner",
                    "market_name": "Zwycięzca meczu",
                    "approved_market_kind": "match_winner",
                    "outcomes": [
                        outcome(321, "1", 2.16, 2.16, status="active"),
                        outcome(322, "2", 1.57, 1.62, status="active"),
                    ],
                }],
            },
        }, player_a="Ivanov Ivan", player_b="Karol Milos"))
        self.assertIsNotNone(selected)
        self.assertEqual(selected["bookmaker"], "betclic")
        self.assertEqual((selected["outcome_id_a"], selected["outcome_id_b"]), (321, 322))

    def test_first_odds_join_returns_one_row_per_outcome(self):
        source = (Path(__file__).resolve().parents[1] / "src" / "neon_events.py").read_text(encoding="utf-8")
        start = source.index("def load_upcoming_events")
        end = source.index("def create_predictions_from_neondb", start)
        query = source[start:end]
        self.assertIn("LEFT JOIN LATERAL", query)
        self.assertIn("ORDER BY h.observed_at ASC, h.id ASC", query)
        self.assertIn("LIMIT 1", query)
        self.assertNotIn("LEFT JOIN tennis_event_odds_history h ON h.outcome_id = o.id", query)


    def test_betclic_provider_payload_resolves_numeric_selections(self):
        selected = select_first_odds(event_with_providers({
            "betclic": {
                "provider_link_id": 33,
                "provider_event_id": "1305070690897920",
                "provider_payload": {"home": "Ivan Ivanov", "away": "Milos Karol"},
                "markets": [{
                    "market_id": 703,
                    "market_type_id": "match_winner",
                    "market_name": "Zwycięzca meczu",
                    "approved_market_kind": "match_winner",
                    "outcomes": [
                        outcome(321, "1", 2.16, 2.16, status="active"),
                        outcome(322, "2", 1.57, 1.62, status="active"),
                    ],
                }],
            },
        }, player_a="Ivanov Ivan", player_b="Karol Milos"))
        self.assertIsNotNone(selected)
        self.assertEqual(selected["bookmaker"], "betclic")
        self.assertEqual((selected["outcome_id_a"], selected["outcome_id_b"]), (321, 322))

    def test_insert_placeholder_count_matches_bound_values(self):
        source = (Path(__file__).resolve().parents[1] / "src" / "neon_events.py").read_text(encoding="utf-8")
        start = source.index('"""INSERT INTO predictions (')
        end = source.index('"""', start + 3)
        query = source[start + 3:end]
        self.assertEqual(query.count("%s"), 26)


if __name__ == "__main__":
    unittest.main()

# Regression coverage for the production prediction INSERT parameter count.
