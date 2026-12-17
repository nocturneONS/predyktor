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


    def test_result_review_api_defaults_to_all_dates_and_returns_global_summary(self):
        source = Path("workers/user-api/index.ts").read_text()
        route_start = source.index('if (url.pathname === "/admin/event-results-review"')
        route_end = source.index('const resultDecision =', route_start)
        route = source[route_start:route_end]
        self.assertIn("${matchDate}::date IS NULL", route)
        self.assertIn('url.searchParams.get("status") ?? "unresolved"', route)
        self.assertIn("AS without_result", route)
        self.assertIn("e.metadata->'result' IS NULL", route)
        self.assertIn("metadata->'result' IS NULL", route)
        self.assertIn("AS pending", route)
        self.assertIn("AS deferred", route)
        self.assertIn("AS rejected", route)
        self.assertIn("AS resolved", route)
        self.assertIn("summary: summaryRows[0]", route)
        self.assertNotIn("yesterday", route.lower())

    def test_manual_result_payload_keeps_standard_settlement_shape(self):
        source = Path("workers/user-api/index.ts").read_text()
        for field in ("source_match_id", "winner_side", "winner_name", "score_raw", "set_score_a", "set_score_b", "result_type"):
            self.assertIn(field, source)


if __name__ == "__main__":
    unittest.main()
