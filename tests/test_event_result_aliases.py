import unittest
from datetime import date, datetime, timezone

from scripts.settle_event_results import (
    _tdi_candidates,
    _tdi_name_matches,
    _tdi_pair_matches,
)
from src.settlement import normalize_name


class ProviderAliasMatchingTests(unittest.TestCase):
    def test_tdi_player_alias_resolves_abbreviated_provider_name(self):
        aliases = {normalize_name("Pieleanu R."): "Rares Teodor Pieleanu"}
        self.assertTrue(_tdi_name_matches("Rares Teodor Pieleanu", "Pieleanu R.", aliases))

    def test_tdi_pair_matching_uses_saved_aliases_in_both_orientations(self):
        aliases = {
            normalize_name("Pieleanu R."): "Rares Teodor Pieleanu",
            normalize_name("Inchauspe P."): "Paul Inchauspe",
        }
        event = {"player_a": "Paul Inchauspe", "player_b": "Rares Teodor Pieleanu"}
        result = {"player_a": "Pieleanu R.", "player_b": "Inchauspe P."}
        self.assertTrue(_tdi_pair_matches(event, result, aliases))

    def test_tdi_tournament_alias_can_resolve_a_provider_event_name(self):
        event = {
            "tournament_name": "Copenhagen Challenger",
            "kickoff_utc": datetime(2026, 12, 8, 12, tzinfo=timezone.utc),
            "player_a": "Paul Inchauspe",
            "player_b": "Rares Teodor Pieleanu",
        }
        result = {
            "match_date": date(2026, 12, 8),
            "tournament": "Kjobenhavn Open",
            "tournament_slug": "kjobenhavn",
            "player_a": "Pieleanu R.",
            "player_b": "Inchauspe P.",
        }
        aliases = {
            "player": {
                normalize_name("Pieleanu R."): "Rares Teodor Pieleanu",
                normalize_name("Inchauspe P."): "Paul Inchauspe",
            },
            "tournament": {
                normalize_name("Kjobenhavn Open"): "Copenhagen Challenger",
            },
        }
        self.assertEqual(_tdi_candidates(event, [result], aliases), [result])


if __name__ == "__main__":
    unittest.main()
