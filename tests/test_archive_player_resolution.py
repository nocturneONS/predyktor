import unittest

from src.pipeline import (
    build_canonical_archive_player_index_from_rows,
    resolve_player,
)


class CanonicalArchivePlayerResolutionTests(unittest.TestCase):
    def test_prefers_authoritative_archive_provider_id(self):
        rows = [
            {
                "canonical_player_id": "player-1",
                "archive_player_id": "A100",
                "normalized_name": "canonical name",
                "normalized_alias": "other known name",
            }
        ]
        indexes = {
            "ATP": {
                "canonical name": {"A200"},
                "other known name": {"A300"},
                "direct archive id record": {"A100"},
            },
            "WTA": {},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"]["player-1"], "A100")

    def test_uses_confirmed_alias_only_when_it_resolves_to_one_archive_id(self):
        rows = [
            {
                "canonical_player_id": "player-unique",
                "archive_player_id": None,
                "normalized_name": "provider canonical spelling",
                "normalized_alias": "alex hernandez",
            },
            {
                "canonical_player_id": "player-ambiguous",
                "archive_player_id": None,
                "normalized_name": "another canonical spelling",
                "normalized_alias": "same abbreviated alias",
            },
        ]
        indexes = {
            "ATP": {
                "alex hernandez": {"H0CD"},
                "same abbreviated alias": {"A001", "A002"},
            },
            "WTA": {},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"], {"player-unique": "H0CD"})
        self.assertNotIn("player-ambiguous", resolved["ATP"])

    def test_archive_ids_are_scoped_to_the_correct_tour(self):
        rows = [{
            "canonical_player_id": "player-shared-name",
            "archive_player_id": None,
            "normalized_name": "same name",
            "normalized_alias": "same name",
        }]
        indexes = {
            "ATP": {"same name": {"ATP-42"}},
            "WTA": {"same name": {"WTA-17"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"]["player-shared-name"], "ATP-42")
        self.assertEqual(resolved["WTA"]["player-shared-name"], "WTA-17")

    def test_direct_archive_id_outside_tour_can_fall_back_to_unique_alias(self):
        rows = [{
            "canonical_player_id": "player-1",
            "archive_player_id": "NOT-IN-ATP",
            "normalized_name": "different display order",
            "normalized_alias": "canonical archive name",
        }]
        indexes = {"ATP": {"canonical archive name": {"ATP-77"}}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"]["player-1"], "ATP-77")

    def test_ambiguous_direct_archive_ids_fail_closed(self):
        rows = [
            {"canonical_player_id": "player-1", "archive_player_id": "ATP-1", "normalized_name": None, "normalized_alias": None},
            {"canonical_player_id": "player-1", "archive_player_id": "ATP-2", "normalized_name": None, "normalized_alias": None},
        ]
        indexes = {"ATP": {"one": {"ATP-1"}, "two": {"ATP-2"}}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertNotIn("player-1", resolved["ATP"])

    def test_name_fallback_remains_exact_and_unique(self):
        index = {
            "alex hernandez": {"H0CD"},
            "alex hernandez jr": {"H0JR"},
            "same name": {"A1", "A2"},
        }
        self.assertEqual(resolve_player(index, "Alex Hernandez"), "H0CD")
        self.assertIsNone(resolve_player(index, "Alex Hernandes"))
        self.assertIsNone(resolve_player(index, "Same Name"))


if __name__ == "__main__":
    unittest.main()
