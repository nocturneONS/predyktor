import csv
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import archive_atp_results_tdi as tdi


class TDIAdjacentDateArchiveTests(unittest.TestCase):
    def test_adjacent_result_is_written_to_annual_archive(self):
        match_url = "https://results.tennisdata.com/en/results/11111111-2222-3333-4444-555555555555"
        parsed = {
            "match_date": "2026-12-12",
            "tour": "CHALLENGER",
            "tournament": "Corcovado Tennis Open",
            "city": "Rio de Janeiro",
            "country": "Brazil",
            "surface": "",
            "source_match_id": "11111111-2222-3333-4444-555555555555",
            "source_provider": "TDI",
            "player_a": "G.Villanueva",
            "player_b": "F.Gomez",
            "winner": "G.Villanueva",
            "score": "6-3 2-0",
            "sets_a": "1",
            "sets_b": "0",
            "result_type": "retirement",
            "duration": "",
            "winner_odds": "",
            "loser_odds": "",
            "winner_mto": "",
            "loser_mto": "",
            "_summary_stats": {},
        }
        with tempfile.TemporaryDirectory() as tmp:
            argv = [
                "archive_atp_results_tdi.py", "--date", "2026-12-13",
                "--output-dir", tmp, "--include-adjacent", "--delay", "0",
            ]
            with patch.object(sys, "argv", argv), \
                 patch.object(tdi, "discover_match_links", return_value=[{
                     "url": match_url, "label": "G.Villanueva F.Gomez 12/12/2026",
                     "source_match_id": parsed["source_match_id"],
                     "listing_date": "2026-12-12",
                 }]), \
                 patch.object(tdi, "fetch_text", return_value="<html></html>"), \
                 patch.object(tdi, "parse_detail_diagnostic", return_value=(parsed, "parsed")), \
                 patch.object(tdi, "fetch_mto_entries", return_value=[]), \
                 patch.object(tdi, "load_neon_odds", return_value=[]), \
                 patch.object(tdi.time, "sleep"):
                self.assertEqual(tdi.main(), 0)

            archive = Path(tmp) / "atp-2026.csv"
            with archive.open(encoding="utf-8-sig", newline="") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["match_date"], "2026-12-12")
            self.assertEqual(rows[0]["source_match_id"], parsed["source_match_id"])
            self.assertEqual(rows[0]["result_type"], "retirement")


if __name__ == "__main__":
    unittest.main()
