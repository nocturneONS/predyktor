import unittest
from datetime import date
from pathlib import Path

from scripts.archive_atp_results_tdi import annual_archive_path as atp_archive_path
from scripts.archive_wta_results_api import annual_archive_path as wta_archive_path


class AnnualResultsArchivePathTests(unittest.TestCase):
    def test_atp_uses_one_file_per_calendar_year(self):
        root = Path("data/archives")
        self.assertEqual(atp_archive_path(root, date(2026, 1, 1)), root / "atp-2026.csv")
        self.assertEqual(atp_archive_path(root, date(2026, 12, 31)), root / "atp-2026.csv")
        self.assertNotEqual(atp_archive_path(root, date(2026, 12, 31)),
                            atp_archive_path(root, date(2027, 1, 1)))

    def test_wta_uses_one_file_per_calendar_year(self):
        root = Path("data/archives")
        self.assertEqual(wta_archive_path(root, date(2026, 1, 1)), root / "wta-2026.csv")
        self.assertEqual(wta_archive_path(root, date(2026, 12, 31)), root / "wta-2026.csv")
        self.assertNotEqual(wta_archive_path(root, date(2026, 12, 31)),
                            wta_archive_path(root, date(2027, 1, 1)))


if __name__ == "__main__":
    unittest.main()
