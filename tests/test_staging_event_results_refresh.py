import unittest
from unittest.mock import patch

from scripts import refresh_event_results


class StagingEventResultsRefreshTests(unittest.TestCase):
    @patch("scripts.refresh_event_results.mark_finished_events_from_archive")
    @patch("scripts.refresh_event_results.load_official_results")
    @patch("scripts.refresh_event_results.archive_recent_results")
    def test_refresh_updates_archives_then_attaches_unique_official_results(
        self, archive_mock, results_mock, attach_mock
    ):
        conn = object()
        archive_mock.return_value = {"status": "succeeded", "errors": [], "runs": []}
        results_mock.return_value = [{"source": "TDI"}, {"source": "WTA"}]
        attach_mock.return_value = {
            "checked": 15, "marked_finished": 15,
            "results_attached": 15, "ambiguous": 0,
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

    @patch("scripts.refresh_event_results.mark_finished_events_from_archive")
    @patch("scripts.refresh_event_results.load_official_results")
    @patch("scripts.refresh_event_results.archive_recent_results")
    def test_partial_source_failure_is_reported_but_successful_results_are_attached(
        self, archive_mock, results_mock, attach_mock
    ):
        conn = object()
        archive_mock.return_value = {
            "status": "partial", "errors": [{"tour": "ATP TDI", "date": "2026-12-16"}],
        }
        results_mock.return_value = [{"source": "WTA"}]
        attach_mock.return_value = {"checked": 2, "results_attached": 1, "ambiguous": 0}

        report = refresh_event_results.refresh_event_results(conn, lookback_days=7)

        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["status_reason"], "one_or_more_official_archive_sources_failed")
        attach_mock.assert_called_once_with(conn, results_mock.return_value)
        self.assertEqual(report["event_status"]["results_attached"], 1)


if __name__ == "__main__":
    unittest.main()
