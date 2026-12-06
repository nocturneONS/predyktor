from __future__ import annotations

import unittest

from src.player_identity_merge import (
    build_merge_plan,
    full_name_token_signature,
    validate_merge_approval,
)


def profile(player_id, name, **extra):
    return {
        "id": player_id,
        "display_name": name,
        "normalized_name": name.casefold(),
        "birth_date": None,
        "handedness": None,
        "merged_into_player_id": None,
        **extra,
    }


def ready_plan(left=None, right=None, **extra):
    return build_merge_plan(
        left or profile("canonical", "Karan Singh"),
        right or profile("duplicate", "Singh Karan"),
        foreign_key_columns=[
            {"table_schema": "public", "table_name": "tennis_events", "column_name": "player_a_id"},
            {"table_schema": "public", "table_name": "tennis_events", "column_name": "player_b_id"},
            {"table_schema": "public", "table_name": "tennis_player_aliases", "column_name": "player_id"},
        ],
        **extra,
    )


def approval():
    return {
        "reviewer": "human-review",
        "reason": "Identity confirmed from independent authoritative records",
        "survivor_player_id": "canonical",
        "merged_player_id": "duplicate",
        "evidence": [
            {"kind": "official_player_profile", "reference": "https://example.test/player/1"},
            {"kind": "birth_date", "reference": "official profile birth date"},
        ],
    }


class PlayerIdentityMergeTests(unittest.TestCase):
    def assertRaisesMessage(self, exception, message, callable_, *args, **kwargs):
        with self.assertRaises(exception) as context:
            callable_(*args, **kwargs)
        self.assertIn(message, str(context.exception))

    def test_full_name_signature_is_order_independent_but_preserves_repetitions(self):
        self.assertEqual(full_name_token_signature("Karan Singh"), full_name_token_signature("Singh Karan"))
        self.assertNotEqual(full_name_token_signature("Bruno Bruno Vieira"), full_name_token_signature("Bruno Vieira"))
        self.assertIsNone(full_name_token_signature("K. Singh"))
        self.assertIsNone(full_name_token_signature("Singh"))

    def test_merge_plan_accepts_only_same_complete_token_signature(self):
        self.assertEqual(ready_plan()["status"], "ready_for_approval")
        self.assertRaisesMessage(
            ValueError, "same complete token signature", ready_plan,
            profile("canonical", "Karan Singh"),
            profile("duplicate", "Karan Singh Junior"),
        )

    def test_merge_plan_blocks_conflicting_birth_date(self):
        self.assertRaisesMessage(
            ValueError, "Conflicting verified identity attribute", ready_plan,
            profile("canonical", "Karan Singh", birth_date="1997-01-01"),
            profile("duplicate", "Singh Karan", birth_date="1998-01-01"),
        )

    def test_merge_plan_blocks_conflicting_handedness(self):
        self.assertRaisesMessage(
            ValueError, "Conflicting verified identity attribute", ready_plan,
            profile("canonical", "Karan Singh", handedness="R"),
            profile("duplicate", "Singh Karan", handedness="L"),
        )

    def test_merge_plan_blocks_conflicting_country_codes(self):
        self.assertRaisesMessage(
            ValueError, "Conflicting verified identity attribute", ready_plan,
            profile("canonical", "Karan Singh", country_code="IND"),
            profile("duplicate", "Singh Karan", country_code="GBR"),
        )

    def test_merge_plan_blocks_conflicting_heights(self):
        self.assertRaisesMessage(
            ValueError, "Conflicting verified identity attribute", ready_plan,
            profile("canonical", "Karan Singh", height_cm=180),
            profile("duplicate", "Singh Karan", height_cm=190),
        )

    def test_merge_plan_blocks_provider_id_collisions(self):
        self.assertRaisesMessage(
            ValueError, "Provider identity collision", ready_plan,
            provider_identity_conflicts=[{"provider": "betfan", "provider_player_id": "42"}],
        )

    def test_merge_plan_blocks_events_that_would_become_self_matches(self):
        self.assertRaisesMessage(
            ValueError, "player-vs-self", ready_plan, self_match_event_count=1,
        )

    def test_merge_plan_retains_all_discovered_foreign_key_columns(self):
        plan = ready_plan()
        self.assertEqual(len(plan["foreign_key_columns"]), 3)
        self.assertIn("public.tennis_events.player_a_id", plan["reference_tables"])
        self.assertIn("public.tennis_events.player_b_id", plan["reference_tables"])

    def test_merge_plan_is_idempotent_for_already_merged_duplicate(self):
        plan = ready_plan(
            profile("canonical", "Karan Singh"),
            profile("duplicate", "Singh Karan", merged_into_player_id="canonical"),
        )
        self.assertEqual(plan["status"], "already_merged")

    def test_merge_plan_rejects_a_survivor_that_is_already_merged(self):
        self.assertRaisesMessage(
            ValueError, "Survivor is already merged", ready_plan,
            profile("canonical", "Karan Singh", merged_into_player_id="other"),
            profile("duplicate", "Singh Karan"),
        )

    def test_merge_approval_requires_two_independent_evidence_classes(self):
        self.assertRaisesMessage(
            ValueError, "two independent evidence classes", validate_merge_approval,
            {
                "reviewer": "reviewer",
                "reason": "Names look the same",
                "evidence": [{"kind": "official_player_profile", "reference": "profile"}],
            },
        )
        validate_merge_approval(approval())

    def test_approval_is_bound_to_exact_uuid_pair(self):
        wrong_pair = approval()
        wrong_pair["merged_player_id"] = "some-other-player"
        self.assertRaisesMessage(
            ValueError, "does not match the merge plan",
            validate_merge_approval, wrong_pair,
            survivor_id="canonical", duplicate_id="duplicate",
        )

    def test_name_similarity_is_not_an_approval_signal(self):
        self.assertRaisesMessage(
            ValueError, "two independent evidence classes", validate_merge_approval,
            {
                "reviewer": "reviewer",
                "reason": "Exact token set match",
                "evidence": [
                    {"kind": "name_similarity", "reference": "same words"},
                    {"kind": "exact_name", "reference": "same tokens"},
                ],
            },
        )


if __name__ == "__main__":
    unittest.main()
