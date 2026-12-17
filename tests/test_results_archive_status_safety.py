import unittest
from unittest.mock import MagicMock, patch

from src.results_archive import mark_finished_events_from_archive


class MarkFinishedEventsFromArchiveSafetyTests(unittest.TestCase):
    def _run_one(self, result_type):
        select_cursor = MagicMock()
        select_cursor.__enter__.return_value = select_cursor
        update_cursor = MagicMock()
        update_cursor.__enter__.return_value = update_cursor
        event = {
            "id": "event-1",
            "kickoff_utc": None,
            "tournament_name": "ATP Sample Open",
            "competition_label": "ATP",
            "status": "scheduled",
            "metadata": {},
            "player_a": "Player A",
            "player_b": "Player B",
        }
        select_cursor.fetchall.return_value = [event]
        conn = MagicMock()
        conn.cursor.side_effect = [select_cursor, update_cursor]

        payload = {
            "result_type": result_type,
            "source_match_id": "official-123",
            "winner_side": "A" if result_type != "cancelled" else None,
        }
        with patch("src.settlement.find_match_candidates", return_value=[{"source_match_id": "official-123"}]), \
             patch("src.results_archive._archive_event_result_payload", return_value=payload):
            report = mark_finished_events_from_archive(
                conn,
                [{
                    "tour": "ATP",
                    "source_status": "final",
                    "result_type": result_type,
                }],
            )

        select_sql = select_cursor.execute.call_args.args[0]
        update_sql = update_cursor.execute.call_args.args[0]
        update_params = update_cursor.execute.call_args.args[1]
        return report, select_sql, update_sql, update_params, conn

    def test_cancelled_official_result_keeps_cancelled_event_status(self):
        report, _, sql, params, conn = self._run_one("cancelled")

        self.assertIn("CASE WHEN %s = 'cancelled' THEN 'cancelled' ELSE 'finished' END", sql)
        self.assertEqual(params[0], "cancelled")
        self.assertEqual(report["results_attached"], 1)
        conn.commit.assert_called_once()

    def test_regular_official_result_marks_event_finished(self):
        report, _, sql, params, _ = self._run_one("regular")

        self.assertIn("CASE WHEN %s = 'cancelled' THEN 'cancelled' ELSE 'finished' END", sql)
        self.assertEqual(params[0], "regular")
        self.assertEqual(report["results_attached"], 1)

    def test_select_and_update_only_accept_events_without_any_result_payload(self):
        _, select_sql, update_sql, _, _ = self._run_one("regular")

        guard = "COALESCE(e.metadata->'result','null'::jsonb) = 'null'::jsonb"
        update_guard = "COALESCE(metadata->'result','null'::jsonb) = 'null'::jsonb"
        self.assertIn(guard, select_sql)
        self.assertIn(update_guard, update_sql)


if __name__ == "__main__":
    unittest.main()
