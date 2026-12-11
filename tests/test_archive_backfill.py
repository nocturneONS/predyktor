import unittest
from datetime import date, timedelta

from src.pipeline import archive_targets_for_pending_predictions, compact_tdi_archive_dates


class FakeCursor:
    def __init__(self, rows):
        self.rows = rows
        self.query = None
        self.params = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params):
        self.query = query
        self.params = params

    def fetchall(self):
        return self.rows


class FakeConnection:
    def __init__(self, rows):
        self.cursor_instance = FakeCursor(rows)

    def cursor(self):
        return self.cursor_instance


class ArchiveBackfillTests(unittest.TestCase):
    def test_targets_only_tours_with_pending_predictions(self):
        today = date(2026, 12, 11)
        conn = FakeConnection([
            {"match_day": date(2026, 12, 7), "archive_tour": "CHALLENGER"},
            {"match_day": date(2026, 12, 8), "archive_tour": "WTA"},
            {"match_day": date(2026, 12, 9), "archive_tour": "ATP"},
        ])

        targets = archive_targets_for_pending_predictions(conn, today, lookback_days=14)

        self.assertEqual(targets["atp"], [
            date(2026, 12, 7), date(2026, 12, 9),
            date(2026, 12, 10), date(2026, 12, 11),
        ])
        self.assertEqual(targets["wta"], [
            date(2026, 12, 8), date(2026, 12, 10), date(2026, 12, 11),
        ])
        self.assertEqual(conn.cursor_instance.params, (14,))
        self.assertIn("status IN ('pending','unresolved')", conn.cursor_instance.query)
        self.assertIn("Europe/Warsaw", conn.cursor_instance.query)

    def test_compacts_adjacent_tdi_dates_without_losing_coverage(self):
        requested = [
            date(2026, 12, 6), date(2026, 12, 7), date(2026, 12, 8),
            date(2026, 12, 9), date(2026, 12, 10), date(2026, 12, 11),
        ]
        targets = compact_tdi_archive_dates(requested)
        self.assertEqual(targets, [date(2026, 12, 7), date(2026, 12, 10)])
        covered = {
            day for center in targets
            for day in (
                center - timedelta(days=1),
                center,
                center + timedelta(days=1),
            )
        }
        self.assertTrue(set(requested).issubset(covered))

    def test_compaction_keeps_annual_archives_separate(self):
        requested = [
            date(2026, 12, 31),
            date(2027, 1, 1),
            date(2027, 1, 2),
        ]
        self.assertEqual(
            compact_tdi_archive_dates(requested),
            [date(2026, 12, 31), date(2027, 1, 2)],
        )

    def test_keeps_fresh_yesterday_and_today_without_pending_rows(self):
        today = date(2026, 12, 11)
        targets = archive_targets_for_pending_predictions(FakeConnection([]), today)

        self.assertEqual(targets, {
            "atp": [date(2026, 12, 10), date(2026, 12, 11)],
            "wta": [date(2026, 12, 10), date(2026, 12, 11)],
        })


if __name__ == "__main__":
    unittest.main()
