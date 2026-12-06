import unittest
import re
from pathlib import Path

from src.neon_events import is_full_player_name, select_first_odds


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


def event_with_providers(providers):
    return {
        "player_a": "Novak Djokovic",
        "player_b": "Carlos Alcaraz",
        "providers": providers,
    }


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
        # One STS outcome plus one eFortuna outcome is not a valid pair.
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



class PredictionInsertSqlTests(unittest.TestCase):
    def test_insert_placeholder_count_matches_bound_values(self):
        source = (Path(__file__).resolve().parents[1] / "src" / "neon_events.py").read_text(encoding="utf-8")
        match = re.search(
            r'"""(INSERT INTO predictions \\(.*?ON CONFLICT\\(provider,provider_match_id\\) DO NOTHING RETURNING id)"""',
            source,
            re.DOTALL,
        )
        self.assertIsNotNone(match)
        self.assertEqual(match.group(1).count("%s"), 26)


if __name__ == "__main__":
    unittest.main()
