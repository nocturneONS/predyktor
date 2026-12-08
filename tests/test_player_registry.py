import unittest

from src.player_registry import normalize_player_name, _participant_fields, _initial_surname_key, _name_order_candidates, _player_name_match_score


class PlayerRegistryParserTests(unittest.TestCase):
    def test_normalize_unicode_initials_and_punctuation(self):
        self.assertEqual(normalize_player_name("García-López"), "garcia lopez")
        self.assertEqual(normalize_player_name("C. Gauff"), "c gauff")

    def test_participant_id_and_slug_are_provider_specific(self):
        name, player_id, slug = _participant_fields({
            "participantId": "ufo:plyr:0x-00jh3",
            "participantName": "Dodin O.",
            "seoName": "dodin-o",
            "type": "HOME",
        })
        self.assertEqual(name, "Dodin O.")
        self.assertEqual(player_id, "ufo:plyr:0x-00jh3")
        self.assertEqual(slug, "dodin-o")

    def test_participant_role_is_not_used_as_tour_or_identity(self):
        name, player_id, slug = _participant_fields({
            "participantId": "9479",
            "participantName": "Gonzalo Villanueva",
            "type": "AWAY",
        })
        self.assertEqual(name, "Gonzalo Villanueva")
        self.assertEqual(player_id, "9479")
        self.assertIsNone(slug)

    def test_surname_initial_provider_format(self):
        self.assertEqual(_initial_surname_key("Hodzic M."), ("m", "hodzic"))
        self.assertEqual(_initial_surname_key("M. Hodzic"), ("m", "hodzic"))
        self.assertIsNone(_initial_surname_key("Mina Hodzic"))

    def test_trailing_initial_matches_multitoken_player_name(self):
        self.assertEqual(_initial_surname_key("Meligeni Alves F."), ("f", "meligeni alves"))
        self.assertEqual(_player_name_match_score("Meligeni Alves F.", "Felipe Meligeni Alves"), 1)
        self.assertEqual(_player_name_match_score("Kozlov S.", "Stefan Kozlov"), 1)
        self.assertEqual(_player_name_match_score("Kozlov S.", "Sasha Kozlov"), 1)
        self.assertEqual(_player_name_match_score("Meligeni Alves X.", "Felipe Meligeni Alves"), 0)

    def test_name_order_candidates_cover_reversed_provider_names(self):
        self.assertEqual(_name_order_candidates("Zhang Shuai"), ["zhang shuai", "shuai zhang"])
        self.assertEqual(
            _name_order_candidates("Talan Lopatic Luka"),
            ["talan lopatic luka", "lopatic luka talan", "luka talan lopatic"],
        )

    def test_unresolved_abbreviation_with_stale_provider_id_fails_closed(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                if "SELECT pi.player_id, p.normalized_name" in self.last_sql:
                    return {"player_id": "stale-player", "normalized_name": "nortey i n"}
                return None

            def fetchall(self):
                return []

        cur = Cursor()
        self.assertIsNone(upsert_player(
            cur, "Nortey I.N.", provider="efortuna", provider_player_id="ufo:plyr:stale"
        ))
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in cur.calls))
        self.assertTrue(any("INSERT INTO tennis_player_identity_review" in sql for sql, _ in cur.calls))

    def test_bookmaker_provider_cannot_opt_in_to_canonical_profile_creation(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []

            def execute(self, sql, params=None):
                self.calls.append((sql, params or ()))

        cur = Cursor()
        with self.assertRaisesRegex(ValueError, "Only historical archive sources"):
            upsert_player(
                cur, "Unknown Bookmaker Player",
                provider="betfan", allow_create=True,
            )
        self.assertEqual(cur.calls, [])

    def test_bookmaker_participant_registration_never_creates_players(self):
        from src.player_registry import register_event_players

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                return None

            def fetchall(self):
                return []

        cur = Cursor()
        result = register_event_players(
            cur,
            {"participants": [
                {"participantId": "ef-1", "participantName": "Unknown Player One"},
                {"participantId": "ef-2", "participantName": "Unknown Player Two"},
            ]},
            provider="efortuna",
            source_context={
                "provider_event_id": "fixture-1",
                "participant_a_name": "Unknown Player One",
                "participant_b_name": "Unknown Player Two",
                "scheduled_at": "2026-12-12T10:00:00+00:00",
                "tournament_name": "Kopenhaga",
            },
        )

        self.assertEqual(result, [None, None])
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in cur.calls))
        self.assertEqual(
            sum("INSERT INTO tennis_player_identity_review" in sql for sql, _ in cur.calls),
            2,
        )
        candidate_queries = [
            sql for sql, _ in cur.calls
            if "FROM tennis_players" in sql or "JOIN tennis_players" in sql
        ]
        self.assertTrue(candidate_queries)
        self.assertTrue(all("public.tennis_player_has_archive_identity" in sql for sql in candidate_queries))
        review_params = next(
            params for sql, params in cur.calls
            if "INSERT INTO tennis_player_identity_review" in sql
        )
        saved_context = review_params[5].obj
        self.assertEqual(saved_context["provider_event_id"], "fixture-1")
        self.assertEqual(saved_context["fixture"]["participant_b_name"], "Unknown Player Two")

    def test_string_participant(self):
        self.assertEqual(_participant_fields("Player Name"), ("Player Name", None, None))

    def test_upsert_player_locks_rotated_names_and_does_not_create_abbreviations(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                if self.last_sql.startswith("INSERT INTO tennis_players"):
                    return {"id": "canonical-player"}
                return None

            def fetchall(self):
                return []

        first = Cursor()
        self.assertEqual(upsert_player(first, "Isaac Nortey", provider="predyktor_archive:ATP"), "canonical-player")
        second = Cursor()
        self.assertEqual(upsert_player(second, "Nortey Isaac", provider="predyktor_archive:ATP"), "canonical-player")

        first_locks = [params[1] for sql, params in first.calls if "pg_advisory_xact_lock" in sql]
        second_locks = [params[1] for sql, params in second.calls if "pg_advisory_xact_lock" in sql]
        self.assertEqual(first_locks, ["isaac nortey", "nortey isaac"])
        self.assertEqual(first_locks, second_locks)

        abbreviated = Cursor()
        self.assertIsNone(upsert_player(abbreviated, "Nortey I.N.", provider="efortuna"))
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in abbreviated.calls))
        self.assertTrue(any("INSERT INTO tennis_player_identity_review" in sql for sql, _ in abbreviated.calls))




class PersistentIdentityResolutionTests(unittest.TestCase):
    def test_full_token_set_resolves_all_word_orders_without_fuzzy_matching(self):
        from src.player_registry import _full_name_token_signature

        self.assertEqual(
            _full_name_token_signature("Tiantsoa Rakotomanga Rajaonah"),
            _full_name_token_signature("Rajaonah Tiantsoa Rakotomanga"),
        )
        self.assertNotEqual(
            _full_name_token_signature("Bruno Bruno Vieira"),
            _full_name_token_signature("Bruno Vieira"),
        )
        self.assertIsNone(_full_name_token_signature("K. Singh"))

    def test_archive_tour_namespace_maps_challenger_to_atp_and_rejects_unknown(self):
        from src.player_registry import _archive_tour_namespace

        self.assertEqual(_archive_tour_namespace("ATP"), "ATP")
        self.assertEqual(_archive_tour_namespace("CHALLENGER"), "ATP")
        self.assertEqual(_archive_tour_namespace("ATP Qualifying"), "ATP")
        self.assertEqual(_archive_tour_namespace("WTA 125"), "WTA")
        self.assertIsNone(_archive_tour_namespace("unknown competition"))

    def test_legacy_archive_id_reuse_requires_exact_full_token_confirmation(self):
        from src.player_registry import _same_full_name_token_set

        self.assertTrue(_same_full_name_token_set("Karan Singh", "Singh Karan"))
        self.assertFalse(_same_full_name_token_set("Karan Singh", "Alex Smith"))
        self.assertFalse(_same_full_name_token_set("K. Singh", "Karan Singh"))

    def test_full_token_set_reuses_one_active_canonical_profile(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                return None

            def fetchall(self):
                if "ARRAY(" in self.last_sql and "tennis_player_aliases" in self.last_sql:
                    return [{"id": "canonical-player"}]
                return []

        cur = Cursor()
        result = upsert_player(
            cur, "Rajaonah Tiantsoa Rakotomanga",
            provider="betfan", provider_player_id="bf-123",
        )
        self.assertEqual(result, "canonical-player")
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in cur.calls))
        self.assertTrue(any("to_jsonb(p)->>'merged_into_player_id' IS NULL" in sql for sql, _ in cur.calls))

    def test_competing_full_token_claims_block_exact_name_fallback(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                if self.last_sql.startswith("INSERT INTO tennis_players"):
                    return {"id": "provisional-player"}
                return None

            def fetchall(self):
                if "ARRAY(" in self.last_sql and "tennis_player_aliases" in self.last_sql:
                    return [{"id": "canonical-exact"}, {"id": "rotated-alias-owner"}]
                return []

        cur = Cursor()
        result = upsert_player(cur, "Karan Singh", provider="betfan")
        self.assertIsNone(result)
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in cur.calls))
        self.assertTrue(any("INSERT INTO tennis_player_identity_review" in sql for sql, _ in cur.calls))
        exact_lookup = [
            sql for sql, _ in cur.calls
            if "WHERE normalized_name=%s" in sql and "metadata->>'source'" not in sql
        ]
        self.assertEqual(exact_lookup, [])

    def test_provider_mapping_to_merged_tombstone_is_repointed_to_canonical(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""
                self.fetchone_calls = 0

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                self.fetchone_calls += 1
                if "SELECT pi.player_id" in self.last_sql:
                    return {
                        "player_id": "tombstone-player",
                        "normalized_name": "karan singh",
                        "merged_into_player_id": "canonical-player",
                    }
                if "SELECT id FROM tennis_players" in self.last_sql:
                    return {"id": "canonical-player"}
                if "INSERT INTO tennis_player_provider_ids" in self.last_sql:
                    return {"player_id": "canonical-player"}
                return None

            def fetchall(self):
                return []

        cur = Cursor()
        result = upsert_player(
            cur, "Singh Karan",
            provider="predyktor_archive:ATP",
            provider_player_id="S0RI",
        )
        self.assertEqual(result, "canonical-player")
        provider_upsert = next(
            params for sql, params in cur.calls
            if "INSERT INTO tennis_player_provider_ids" in sql
        )
        self.assertTrue(provider_upsert[-1])
        self.assertTrue(any("DELETE FROM tennis_player_aliases" in sql for sql, _ in cur.calls))

    def test_exact_full_name_duplicate_profiles_use_transactional_merge_rule(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                if "to_regprocedure('public.merge_exact_name_player_duplicates" in self.last_sql:
                    return {"available": True}
                if "SELECT public.merge_exact_name_player_duplicates" in self.last_sql:
                    return {"player_id": "archive-canonical"}
                return None

            def fetchall(self):
                if "FROM tennis_players p" in self.last_sql and "ARRAY(" in self.last_sql:
                    return [{"id": "archive-canonical"}, {"id": "efortuna-duplicate"}]
                return []

        cur = Cursor()
        result = upsert_player(
            cur, "Perez Brandon", provider="predyktor_archive:ATP", provider_player_id="ATP-123"
        )
        self.assertEqual(result, "archive-canonical")
        merge_call = next(
            params for sql, params in cur.calls
            if "SELECT public.merge_exact_name_player_duplicates" in sql
        )
        self.assertEqual(merge_call[0], ["archive-canonical", "efortuna-duplicate"])
        self.assertFalse(any("INSERT INTO tennis_player_identity_review" in sql for sql, _ in cur.calls))

    def test_exact_full_name_duplicates_block_when_merge_migration_is_missing(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                if "to_regprocedure('public.merge_exact_name_player_duplicates" in self.last_sql:
                    return {"available": False}
                return None

            def fetchall(self):
                if "FROM tennis_players p" in self.last_sql and "ARRAY(" in self.last_sql:
                    return [{"id": "profile-a"}, {"id": "profile-b"}]
                return []

        cur = Cursor()
        result = upsert_player(cur, "Perez Brandon", provider="efortuna")
        self.assertIsNone(result)
        self.assertTrue(any("INSERT INTO tennis_player_identity_review" in sql for sql, _ in cur.calls))
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in cur.calls))

    def test_unique_initial_surname_candidate_is_review_only(self):
        from src.player_registry import upsert_player

        class Cursor:
            def __init__(self):
                self.calls = []
                self.last_sql = ""

            def execute(self, sql, params=None):
                self.last_sql = sql
                self.calls.append((sql, params or ()))

            def fetchone(self):
                return None

            def fetchall(self):
                if "SELECT id, normalized_name FROM tennis_players" in self.last_sql:
                    return [{"id": "candidate-player", "normalized_name": "felipe meligeni alves"}]
                return []

        cur = Cursor()
        result = upsert_player(cur, "Meligeni Alves F.", provider="betfan")
        self.assertIsNone(result)
        self.assertFalse(any(sql.startswith("INSERT INTO tennis_players") for sql, _ in cur.calls))
        self.assertFalse(any("INSERT INTO tennis_player_aliases" in sql for sql, _ in cur.calls))
        review = next(
            params for sql, params in cur.calls
            if "INSERT INTO tennis_player_identity_review" in sql
        )
        self.assertIn("candidate-player", review[4].obj)


if __name__ == "__main__":
    unittest.main()
