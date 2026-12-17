import unittest

from scripts.archive_atp_results_tdi import archive_exit_code


class TDIArchiveExitCodeTests(unittest.TestCase):
    def test_any_detail_failures_make_command_fail_even_when_other_rows_succeeded(self):
        self.assertEqual(archive_exit_code(12, 8, 2, 1), 1)

    def test_no_candidates_or_existing_complete_rows_is_success(self):
        self.assertEqual(archive_exit_code(0, 0, 0, 0), 0)

    def test_empty_day_with_discovered_links_is_nonzero(self):
        self.assertEqual(archive_exit_code(4, 0, 0, 0), 3)

    def test_existing_complete_rows_allow_empty_new_fetch(self):
        self.assertEqual(archive_exit_code(4, 0, 4, 0), 0)


if __name__ == "__main__":
    unittest.main()
