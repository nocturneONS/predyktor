from datetime import date

from src.pipeline import archive_targets_for_pending_predictions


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


def test_archive_backfill_targets_only_tours_with_pending_predictions():
    today = date(2026, 12, 11)
    conn = FakeConnection([
        {"match_day": date(2026, 12, 7), "archive_tour": "CHALLENGER"},
        {"match_day": date(2026, 12, 8), "archive_tour": "WTA"},
        {"match_day": date(2026, 12, 9), "archive_tour": "ATP"},
    ])

    targets = archive_targets_for_pending_predictions(conn, today, lookback_days=14)

    assert targets["atp"] == [
        date(2026, 12, 7), date(2026, 12, 9),
        date(2026, 12, 10), date(2026, 12, 11),
    ]
    assert targets["wta"] == [
        date(2026, 12, 8), date(2026, 12, 10), date(2026, 12, 11),
    ]
    assert conn.cursor_instance.params == (14,)
    assert "status IN ('pending','unresolved')" in conn.cursor_instance.query
    assert "Europe/Warsaw" in conn.cursor_instance.query


def test_archive_backfill_keeps_fresh_yesterday_and_today_even_without_pending_rows():
    today = date(2026, 12, 11)
    targets = archive_targets_for_pending_predictions(FakeConnection([]), today)

    assert targets == {
        "atp": [date(2026, 12, 10), date(2026, 12, 11)],
        "wta": [date(2026, 12, 10), date(2026, 12, 11)],
    }
