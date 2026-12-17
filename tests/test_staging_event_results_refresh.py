import unittest
from unittest.mock import patch

from scripts import refresh_event_results


class StagingEventResultsRefreshTests(unittest.TestCase):
    @patch("scripts.refresh_event_results.settle_staging_official_predictions")
    @patch("scripts.refresh_event_results.mark_finished_events_from_archive")
    @patch("scripts.refresh_event_results.load_official_results")
    @patch("scripts.refresh_event_results.archive_recent_results")
    def test_refresh_updates_archives_then_attaches_unique_official_results(
        self, archive_mock, results_mock, attach_mock, settlement_mock
    ):
        conn = object()
        archive_mock.return_value = {"status": "succeeded", "errors": [], "runs": []}
        results_mock.return_value = [{"source": "TDI"}, {"source": "WTA"}]
        attach_mock.return_value = {
            "checked": 15, "marked_finished": 15,
            "results_attached": 15, "ambiguous": 0,
        }
        settlement_mock.return_value = {
            "predictions": {"settled": 12, "void": 1, "unresolved": 0},
            "coupons": {"settled_legs": 4},
        }

        report = refresh_event_results.refresh_event_results(conn, lookback_days=14)

        archive_mock.assert_called_once_with(
            conn, lookback_days=14, include_tns_fallback=False
        )
        results_mock.assert_called_once_with()
        attach_mock.assert_called_once_with(conn, results_mock.return_value)
        self.assertEqual(report["status"], "succeeded")
        self.assertEqual(report["official_results"], 2)
        self.assertEqual(report["event_status"]["results_attached"], 15)
        settlement_mock.assert_called_once_with(conn, results_mock.return_value)
        self.assertEqual(report["settlement"]["predictions"]["settled"], 12)

    @patch("scripts.refresh_event_results.settle_staging_official_predictions")
    @patch("scripts.refresh_event_results.mark_finished_events_from_archive")
    @patch("scripts.refresh_event_results.load_official_results")
    @patch("scripts.refresh_event_results.archive_recent_results")
    def test_partial_source_failure_is_reported_but_successful_results_are_attached(
        self, archive_mock, results_mock, attach_mock, settlement_mock
    ):
        conn = object()
        archive_mock.return_value = {
            "status": "partial", "errors": [{"tour": "ATP TDI", "date": "2026-12-16"}],
        }
        results_mock.return_value = [{"source": "WTA"}]
        attach_mock.return_value = {"checked": 2, "results_attached": 1, "ambiguous": 0}
        settlement_mock.return_value = {
            "predictions": {"settled": 0, "void": 0, "unresolved": 0},
            "coupons": {"settled_legs": 0},
        }

        report = refresh_event_results.refresh_event_results(conn, lookback_days=7)

        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["status_reason"], "one_or_more_official_archive_sources_failed")
        attach_mock.assert_called_once_with(conn, results_mock.return_value)
        self.assertEqual(report["event_status"]["results_attached"], 1)


    def test_scoped_settlement_only_receives_events_with_official_results(self):
        class Cursor:
            def __init__(self, rows):
                self.rows = rows
                self.rowcount = 0
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def execute(self, query, params=None):
                self.rows = (
                    [{"event_id": "event-1", "provider_match_id": "event-1"}]
                    if "SELECT DISTINCT e.id::text" in query
                    else [{"status": "settled", "predictions": 1}]
                )
            def fetchall(self): return self.rows

        class Connection:
            def __init__(self): self.commit_count = 0
            def cursor(self): return Cursor([])
            def commit(self): self.commit_count += 1

        conn = Connection()
        official = [{"source": "TDI"}]
        with patch("scripts.refresh_event_results.settle_predictions") as predictions_mock, \
             patch("scripts.refresh_event_results.settle_user_coupons") as coupons_mock:
            predictions_mock.return_value = {"checked": 1, "settled": 1, "void": 0, "unresolved": 0}
            coupons_mock.return_value = {"checked": 1, "settled_legs": 1, "ambiguous": 0, "coupons_updated": 1}

            report = refresh_event_results.settle_staging_official_predictions(conn, official)

        predictions_mock.assert_called_once_with(
            conn, lookback_days=30, official_results=official,
            provider_match_ids=["event-1"],
        )
        coupons_mock.assert_called_once_with(
            conn, official_results=official, event_ids=["event-1"],
        )
        self.assertEqual(report["scope_events"], 1)
        self.assertEqual(report["predictions"]["status_counts"], {"settled": 1})
        self.assertEqual(conn.commit_count, 1)

if __name__ == "__main__":
    unittest.main()
