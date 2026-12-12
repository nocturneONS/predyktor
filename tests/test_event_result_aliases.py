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

    def test_tdi_abbreviations_match_complete_names_without_manual_crosswalk(self):
        self.assertTrue(_tdi_name_matches("Demin Yaroslav", "Demin Y."))
        self.assertTrue(_tdi_name_matches("Jakub Kumstat", "J.Kumstat"))
        self.assertTrue(_tdi_name_matches("Botic van de Zandschulp", "B.van de Zandschulp"))
        self.assertTrue(_tdi_name_matches("Rares Teodor Pieleanu", "Pieleanu R."))

    def test_tdi_name_matching_rejects_single_shared_token(self):
        self.assertFalse(_tdi_name_matches("Alex Smith", "Alex Jones"))
        self.assertFalse(_tdi_name_matches("Juan Gomez", "Pedro Gomez"))
        self.assertFalse(_tdi_name_matches("Pieleanu", "Rares Teodor Pieleanu"))

    def test_tdi_name_matching_accepts_missing_given_names(self):
        self.assertTrue(_tdi_name_matches("Rares Teodor Pieleanu", "Rares Pieleanu"))
        self.assertTrue(_tdi_name_matches("Rares Teodor Pieleanu", "Pieleanu Rares"))
        self.assertTrue(_tdi_name_matches("Maria Camila Osorio Serrano", "Maria Osorio"))
        self.assertTrue(_tdi_name_matches("Juan Martin Del Potro", "Del Potro Juan"))

    def test_tdi_name_matching_normalizes_diacritics_and_order(self):
        self.assertTrue(_tdi_name_matches("João Fonseca", "Fonseca Joao"))
        self.assertTrue(_tdi_name_matches("Łukasz Kubot", "Kubot Lukasz"))
        self.assertTrue(_tdi_name_matches("Jiri Lehecka", "Jiří Lehečka"))

    def test_tdi_name_matching_rejects_ambiguous_initials(self):
        self.assertFalse(_tdi_name_matches("John James Smith", "J. Smith"))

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

    def test_tdi_candidates_excludes_adjacent_day_duplicate_doubles_match(self):
        event = {
            "tournament_name": "Nonthaburi 3 Challenger",
            "kickoff_utc": datetime(2026, 12, 8, 8, 57, tzinfo=timezone.utc),
            "player_a": "Hoole Casey",
            "player_b": "Sach Tai Leonard",
        }
        singles = {
            "match_date": date(2026, 12, 8),
            "tournament": "Bangkok Open 3 Nonthaburi",
            "tournament_slug": "nonthaburi",
            "player_a": "T.Sach",
            "player_b": "C.Hoole",
        }
        next_day_doubles = {
            "match_date": date(2026, 12, 9),
            "tournament": "Bangkok Open 3 Nonthaburi",
            "tournament_slug": "nonthaburi",
            "player_a": "C.Hoole",
            "player_b": "T.Sach",
        }
        self.assertEqual(_tdi_candidates(event, [singles, next_day_doubles]), [singles])


    def test_tdi_event_exact_local_date_prevents_next_day_candidate(self):
        event = {
            "tournament_name": "Nonthaburi 3 Challenger",
            "kickoff_utc": datetime(2026, 12, 8, 8, 57, tzinfo=timezone.utc),
            "player_a": "Hoole Casey",
            "player_b": "Sach Tai Leonard",
        }
        singles = {
            "match_date": date(2026, 12, 8), "tournament": "Bangkok Open 3 Nonthaburi",
            "tournament_slug": "nonthaburi", "player_a": "T.Sach", "player_b": "C.Hoole",
        }
        next_day = {
            "match_date": date(2026, 12, 9), "tournament": "Bangkok Open 3 Nonthaburi",
            "tournament_slug": "nonthaburi", "player_a": "C.Hoole", "player_b": "T.Sach",
        }
        self.assertEqual(_tdi_candidates(event, [singles, next_day]), [singles])

if __name__ == "__main__":
    unittest.main()
