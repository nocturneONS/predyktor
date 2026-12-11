import unittest

from src.pipeline import (
    build_canonical_archive_player_index,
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
            "model_tour": "ATP",
        }]
        indexes = {
            "ATP": {"same name": {"ATP-42"}},
            "WTA": {"same name": {"WTA-17"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"]["player-shared-name"], "ATP-42")
        self.assertNotIn("player-shared-name", resolved["WTA"])

    def test_tour_scoped_provider_id_is_never_reused_in_the_other_tour(self):
        rows = [{
            "canonical_player_id": "player-atp",
            "archive_provider": "predyktor_archive:ATP",
            "archive_player_id": "SHARED-42",
            "normalized_name": "same full name",
            "normalized_alias": "same full name",
            "model_tour": "ATP",
        }]
        indexes = {
            "ATP": {"same full name": {"SHARED-42"}},
            "WTA": {"same full name": {"SHARED-42"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"], {"player-atp": "SHARED-42"})
        self.assertNotIn("player-atp", resolved["WTA"])

    def test_provider_namespace_scopes_alias_matching_even_without_event_tour(self):
        rows = [{
            "canonical_player_id": "player-atp",
            "archive_provider": "predyktor_archive:ATP",
            "archive_player_id": None,
            "normalized_name": "same full name",
            "normalized_alias": "same full name",
        }]
        indexes = {
            "ATP": {"same full name": {"ATP-42"}},
            "WTA": {"same full name": {"WTA-17"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"], {"player-atp": "ATP-42"})
        self.assertNotIn("player-atp", resolved["WTA"])

    def test_archive_provider_tour_conflict_with_event_tour_fails_closed(self):
        rows = [{
            "canonical_player_id": "cross-tour-profile",
            "archive_provider": "predyktor_archive:WTA",
            "archive_player_id": "WTA-17",
            "normalized_name": "same full name",
            "normalized_alias": "same full name",
            "model_tour": "ATP",
        }]
        indexes = {
            "ATP": {"same full name": {"ATP-42"}},
            "WTA": {"same full name": {"WTA-17"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertNotIn("cross-tour-profile", resolved["ATP"])
        self.assertNotIn("cross-tour-profile", resolved["WTA"])

    def test_legacy_unscoped_id_shared_by_tours_is_not_authoritative(self):
        rows = [{
            "canonical_player_id": "player-atp",
            "archive_provider": "predyktor_archive",
            "archive_player_id": "SHARED-42",
            "normalized_name": "unmatched canonical name",
            "normalized_alias": None,
            "model_tour": "ATP",
        }]
        indexes = {
            "ATP": {"archive atp name": {"SHARED-42"}},
            "WTA": {"archive wta name": {"SHARED-42"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertNotIn("player-atp", resolved["ATP"])
        self.assertNotIn("player-atp", resolved["WTA"])

    def test_profile_active_in_both_model_tours_is_not_mapped(self):
        rows = [
            {
                "canonical_player_id": "cross-tour-profile",
                "archive_player_id": None,
                "normalized_name": "same full name",
                "normalized_alias": "same full name",
                "model_tour": "ATP",
            },
            {
                "canonical_player_id": "cross-tour-profile",
                "archive_player_id": None,
                "normalized_name": "same full name",
                "normalized_alias": "same full name",
                "model_tour": "WTA",
            },
        ]
        indexes = {
            "ATP": {"same full name": {"ATP-42"}},
            "WTA": {"same full name": {"WTA-17"}},
        }

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertNotIn("cross-tour-profile", resolved["ATP"])
        self.assertNotIn("cross-tour-profile", resolved["WTA"])

    def test_database_bridge_reads_namespaced_archive_ids_and_event_tour(self):
        class FakeCursor:
            def __init__(self):
                self.calls = 0
                self.queries = []

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def execute(self, sql):
                self.calls += 1
                self.queries.append(sql)

            def fetchall(self):
                if self.calls == 1:
                    return [{
                        "canonical_player_id": "player-atp",
                        "archive_provider": "predyktor_archive:ATP",
                        "archive_player_id": "SHARED-42",
                        "normalized_name": "same full name",
                        "normalized_alias": "same full name",
                        "model_tour": "ATP",
                    }]
                return []

        class FakeConnection:
            def __init__(self):
                self.fake_cursor = FakeCursor()

            def cursor(self):
                return self.fake_cursor

        conn = FakeConnection()
        indexes = {
            "ATP": {"same full name": {"SHARED-42"}},
            "WTA": {"same full name": {"SHARED-42"}},
        }

        resolved = build_canonical_archive_player_index(conn, indexes)

        self.assertEqual(resolved["ATP"], {"player-atp": "SHARED-42"})
        self.assertNotIn("player-atp", resolved["WTA"])
        self.assertIn("pi.provider LIKE 'predyktor_archive:%'", conn.fake_cursor.queries[0])
        self.assertIn("AS model_tour", conn.fake_cursor.queries[0])
        self.assertIn("p.merged_into_player_id IS NULL", conn.fake_cursor.queries[0])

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


    def test_exact_full_token_match_ignores_token_order(self):
        rows = [{
            "canonical_player_id": "player-reversed",
            "archive_player_id": None,
            "normalized_name": "singh karan",
            "normalized_alias": "karan singh",
        }]
        indexes = {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"]["player-reversed"], "S0RI")

    def test_token_order_match_rejects_initials(self):
        rows = [{
            "canonical_player_id": "player-initial",
            "archive_player_id": None,
            "normalized_name": "k singh",
            "normalized_alias": "k singh",
        }]
        indexes = {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertNotIn("player-initial", resolved["ATP"])

    def test_token_order_match_does_not_duplicate_an_owned_archive_id(self):
        rows = [
            {
                "canonical_player_id": "canonical-owner",
                "archive_player_id": "S0RI",
                "normalized_name": "karan singh",
                "normalized_alias": None,
            },
            {
                "canonical_player_id": "duplicate-profile",
                "archive_player_id": None,
                "normalized_name": "singh karan",
                "normalized_alias": "karan singh",
            },
        ]
        indexes = {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"], {"canonical-owner": "S0RI"})

    def test_competing_token_order_aliases_fail_closed(self):
        rows = [
            {"canonical_player_id": "player-1", "archive_player_id": None,
             "normalized_name": "singh karan", "normalized_alias": None},
            {"canonical_player_id": "player-2", "archive_player_id": None,
             "normalized_name": "karan singh", "normalized_alias": None},
        ]
        indexes = {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertEqual(resolved["ATP"], {})

    def test_ambiguous_token_order_candidate_fails_closed(self):
        rows = [{
            "canonical_player_id": "player-ambiguous",
            "archive_player_id": None,
            "normalized_name": "singh karan",
            "normalized_alias": None,
        }]
        indexes = {"ATP": {"karan singh": {"S0RI", "S0RJ"}}, "WTA": {}}

        resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

        self.assertNotIn("player-ambiguous", resolved["ATP"])


if __name__ == "__main__":
    unittest.main()


class PipelineMatchIntelligenceWiringTests(unittest.TestCase):
    def test_pipeline_exposes_the_event_match_intelligence_builder(self):
        import inspect
        from src.pipeline import build_event_match_intelligence

        self.assertEqual(
            list(inspect.signature(build_event_match_intelligence).parameters),
            ["conn", "archive_player_ids"],
        )
