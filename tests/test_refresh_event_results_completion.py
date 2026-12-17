import unittest
from unittest.mock import patch

from scripts.refresh_event_results import refresh_event_results


class RefreshCompletionCriteriaTests(unittest.TestCase):
    @patch("scripts.refresh_event_results.mark_finished_events_from_archive")
    @patch("scripts.refresh_event_results.load_official_results", return_value=[{"id": 1}])
    @patch("scripts.refresh_event_results.archive_recent_results")
    def test_source_errors_make_refresh_failed(self, archive, load, attach):
        archive.return_value = {"errors": [{"tour": "ATP", "error": "HTTP 503"}]}
        attach.return_value = {"checked": 4, "results_attached": 2}
        report = refresh_event_results(object())
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["status_reason"], "one_or_more_official_archive_sources_failed")

    @patch("scripts.refresh_event_results.mark_finished_events_from_archive",
           return_value={"checked": 4, "results_attached": 0, "ambiguous": 1})
    @patch("scripts.refresh_event_results.load_official_results", return_value=[{"id": 1}])
    @patch("scripts.refresh_event_results.archive_recent_results", return_value={"errors": []})
    def test_checked_events_without_any_attachment_are_partial(self, archive, load, attach):
        report = refresh_event_results(object())
        self.assertEqual(report["status"], "partial")
        self.assertEqual(
            report["status_reason"],
            "eligible_events_checked_but_no_official_results_attached",
        )

    @patch("scripts.refresh_event_results.mark_finished_events_from_archive",
           return_value={"checked": 0, "results_attached": 0, "ambiguous": 0})
    @patch("scripts.refresh_event_results.load_official_results", return_value=[])
    @patch("scripts.refresh_event_results.archive_recent_results", return_value={"errors": []})
    def test_no_eligible_events_is_not_misclassified_as_failure(self, archive, load, attach):
        report = refresh_event_results(object())
        self.assertEqual(report["status"], "succeeded")


if __name__ == "__main__":
    unittest.main()
