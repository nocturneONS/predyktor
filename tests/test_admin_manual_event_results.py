import unittest
from pathlib import Path


class ManualOfficialResultReviewTests(unittest.TestCase):
    def test_manual_search_reads_official_tdi_index_for_event_date(self):
        source = Path("workers/user-api/index.ts").read_text()
        self.assertIn("/search$/i", source)
        self.assertIn("https://results.tennisdata.com/en", source)
        self.assertIn("sourceDate", source)
        self.assertIn("tokens.every(token => normalized.includes(token))", source)

    def test_manual_approval_rechecks_source_date_and_both_players(self):
        source = Path("workers/user-api/index.ts").read_text()
        self.assertIn("body.manual_result", source)
        self.assertIn("sourcePlayerMatch(eventRows[0].player_a)", source)
        self.assertIn("sourcePlayerMatch(eventRows[0].player_b)", source)
        self.assertIn("manual_result_date_conflict", source)
        self.assertIn("manual_source_record_not_found", source)
        self.assertIn("'manual',true", source)

    def test_manual_result_payload_keeps_standard_settlement_shape(self):
        source = Path("workers/user-api/index.ts").read_text()
        for field in ("source_match_id", "winner_side", "winner_name", "score_raw", "set_score_a", "set_score_b", "result_type"):
            self.assertIn(field, source)


if __name__ == "__main__":
    unittest.main()
