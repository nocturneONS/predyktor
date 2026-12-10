import csv
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch

from scripts.archive_atp_fallback import export_fallback


class ATPFallbackArchiveTests(unittest.TestCase):
    def event(self):
        return {
            "event_id": "event-1",
            "kickoff_utc": datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc),
            "tournament_name": "Nonthaburi Challenger",
            "tourney_name": "Nonthaburi Challenger",
            "competition_label": "ATP Challenger",
            "player_a": "Alex Smith",
            "player_b": "Ben Jones",
        }

    def write_tdi(self, root):
        directory = Path(root)
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "atp-2026.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=[
                "match_date", "tour", "tournament", "city", "player_a", "player_b",
                "winner", "score", "sets_a", "sets_b", "result_type",
                "source_match_id", "source_provider",
            ])
            writer.writeheader()
            writer.writerow({
                "match_date": "2026-12-09", "tour": "Challenger",
                "tournament": "Nonthaburi Challenger", "city": "Nonthaburi",
                "player_a": "Alex Smith", "player_b": "Ben Jones",
                "winner": "Alex Smith", "score": "6-4 6-4",
                "sets_a": "2", "sets_b": "0", "result_type": "regular",
                "source_match_id": "tdi-match-1", "source_provider": "TDI",
            })
        return path

    def test_atp_com_is_not_called_when_tdi_has_a_unique_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            output_dir = Path(tmp)
            self.write_tdi(tmp)
            with patch("scripts.archive_atp_fallback._events_for_date", return_value=[self.event()]), \
                 patch("scripts.archive_atp_fallback._tdi_aliases", return_value={"player": {}, "tournament": {}, "city": {}}), \
                 patch("scripts.archive_atp_fallback.fetch_atp_results_for_date") as atp:
                result = export_fallback(date(2026, 12, 9), output_dir)
            atp.assert_not_called()
            self.assertEqual(result["tdi_matches_found"], 1)
            self.assertEqual(result["fallback_events"], 0)
            with (output_dir / "atp-2026.csv").open("r", encoding="utf-8-sig", newline="") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["source_match_id"], "tdi-match-1")

    def test_atp_com_is_called_only_for_a_match_missing_from_tdi(self):
        with tempfile.TemporaryDirectory() as tmp:
            output_dir = Path(tmp)
            fallback_result = {
                "tour": "CHALLENGER", "match_date": date(2026, 12, 9),
                "player_a": "Alex Smith", "player_b": "Ben Jones",
                "winner_side": "B", "score_raw": "4-6 4-6",
                "set_score_a": 0, "set_score_b": 2,
                "result_type": "regular", "source": "ATP",
                "source_match_id": "ATP:2891:2026:match-2",
                "source_url": "https://www.atptour.com/example",
                "source_status": "final", "tournament": "Nonthaburi Challenger",
                "tournament_slug": "nonthaburi",
            }
            with patch("scripts.archive_atp_fallback._events_for_date", return_value=[self.event()]), \
                 patch("scripts.archive_atp_fallback._tdi_aliases", return_value={"player": {}, "tournament": {}, "city": {}}), \
                 patch("scripts.archive_atp_fallback.fetch_atp_results_for_date", return_value=[fallback_result]) as atp:
                result = export_fallback(date(2026, 12, 9), output_dir)
            atp.assert_called_once()
            self.assertEqual(result["fallback_events"], 1)
            self.assertEqual(result["fallback_rows_added"], 1)
            with (output_dir / "atp-2026.csv").open("r", encoding="utf-8-sig", newline="") as handle:
                row = next(csv.DictReader(handle))
            self.assertEqual(row["source_provider"], "ATP")
            self.assertEqual(row["winner"], "Ben Jones")
            self.assertEqual(row["tour"], "Challenger")
            with patch("scripts.archive_atp_fallback._events_for_date", return_value=[self.event()]), \
                 patch("scripts.archive_atp_fallback._tdi_aliases", return_value={"player": {}, "tournament": {}, "city": {}}), \
                 patch("scripts.archive_atp_fallback.fetch_atp_results_for_date") as second_atp:
                second = export_fallback(date(2026, 12, 9), output_dir)
            second_atp.assert_not_called()
            self.assertEqual(second["existing_fallback_matches"], 1)
            self.assertEqual(second["fallback_rows_added"], 0)


if __name__ == "__main__":
    unittest.main()
