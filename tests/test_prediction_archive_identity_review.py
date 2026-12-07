import unittest

from src.pipeline import (
    build_archive_identity_candidate_indexes,
    suggest_archive_identity_candidates,
)


class PredictionArchiveIdentityCandidateTests(unittest.TestCase):
    def make_indexes(self, archive_index):
        token_index, id_names = build_archive_identity_candidate_indexes(archive_index)
        return token_index, id_names

    def test_exact_name_candidate_is_suggested_but_requires_review(self):
        index = {"karan singh": {"S0RI"}}
        token_index, id_names = self.make_indexes(index)

        candidates, reason = suggest_archive_identity_candidates(
            "Karan Singh", index, token_index, id_names
        )

        self.assertEqual(reason, "unique_candidate_requires_review")
        self.assertEqual(candidates, [{
            "archive_player_id": "S0RI",
            "archive_names": ["karan singh"],
        }])

    def test_full_token_order_variant_is_suggested(self):
        index = {"karan singh": {"S0RI"}}
        token_index, id_names = self.make_indexes(index)

        candidates, reason = suggest_archive_identity_candidates(
            "Singh Karan", index, token_index, id_names
        )

        self.assertEqual(reason, "unique_candidate_requires_review")
        self.assertEqual([item["archive_player_id"] for item in candidates], ["S0RI"])

    def test_initials_are_not_used_for_candidate_suggestions(self):
        index = {"karan singh": {"S0RI"}}
        token_index, id_names = self.make_indexes(index)

        candidates, reason = suggest_archive_identity_candidates(
            "K Singh", index, token_index, id_names
        )

        self.assertEqual(candidates, [])
        self.assertEqual(reason, "no_archive_match")

    def test_multiple_ids_with_same_full_tokens_remain_ambiguous(self):
        index = {"karan singh": {"S0RI", "S0RJ"}}
        token_index, id_names = self.make_indexes(index)

        candidates, reason = suggest_archive_identity_candidates(
            "Singh Karan", index, token_index, id_names
        )

        self.assertEqual(reason, "ambiguous_archive_match")
        self.assertEqual(
            [item["archive_player_id"] for item in candidates],
            ["S0RI", "S0RJ"],
        )

    def test_exact_match_takes_precedence_over_token_order_candidates(self):
        index = {
            "karan singh": {"S0RI"},
            "singh karan": {"S0RJ"},
        }
        token_index, id_names = self.make_indexes(index)

        candidates, reason = suggest_archive_identity_candidates(
            "Karan Singh", index, token_index, id_names
        )

        self.assertEqual(reason, "unique_candidate_requires_review")
        self.assertEqual([item["archive_player_id"] for item in candidates], ["S0RI"])

    def test_candidates_are_scoped_to_the_supplied_tour_index(self):
        atp_index = {"same name": {"ATP-1"}}
        wta_index = {"same name": {"WTA-1"}}
        atp_tokens, atp_names = self.make_indexes(atp_index)
        wta_tokens, wta_names = self.make_indexes(wta_index)

        atp_candidates, _ = suggest_archive_identity_candidates(
            "Same Name", atp_index, atp_tokens, atp_names
        )
        wta_candidates, _ = suggest_archive_identity_candidates(
            "Same Name", wta_index, wta_tokens, wta_names
        )

        self.assertEqual([item["archive_player_id"] for item in atp_candidates], ["ATP-1"])
        self.assertEqual([item["archive_player_id"] for item in wta_candidates], ["WTA-1"])


if __name__ == "__main__":
    unittest.main()
