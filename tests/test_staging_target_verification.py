import unittest
from unittest.mock import MagicMock

from scripts.refresh_event_results import verify_staging_target


class StagingTargetVerificationTests(unittest.TestCase):
    def _connection(self, database_name="neondb", branch_id="br-green-river-bhcbm40k"):
        conn = MagicMock()
        cursor = conn.cursor.return_value.__enter__.return_value
        cursor.fetchone.return_value = {
            "database_name": database_name,
            "branch_id": branch_id,
        }
        return conn, cursor

    def test_accepts_only_the_explicit_staging_branch_and_database(self):
        conn, cursor = self._connection()
        verify_staging_target(conn, "br-green-river-bhcbm40k")
        cursor.execute.assert_called_once_with(
            "SELECT current_database() AS database_name, current_setting('neon.branch_id', true) AS branch_id"
        )

    def test_rejects_production_or_any_other_branch(self):
        conn, _ = self._connection(branch_id="br-production-branch")
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            verify_staging_target(conn, "br-green-river-bhcbm40k")

    def test_rejects_wrong_database(self):
        conn, _ = self._connection(database_name="postgres")
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            verify_staging_target(conn, "br-green-river-bhcbm40k")

    def test_rejects_missing_expected_branch_allowlist_before_query(self):
        conn = MagicMock()
        with self.assertRaisesRegex(RuntimeError, "Missing STAGING_NEON_EXPECTED_BRANCH_ID"):
            verify_staging_target(conn, "")
        conn.cursor.assert_not_called()


if __name__ == "__main__":
    unittest.main()
