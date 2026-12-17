from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
MIGRATION_PATH = ROOT / "migrations/20261217_staging_ingestion_admin_role_separation.sql"


class StagingIngestionAdminRoleSeparationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = MIGRATION_PATH.read_text(encoding="utf-8").lower()

    def test_migration_is_explicitly_staging_only(self):
        self.assertIn("staging-only", self.sql)
        self.assertIn("do not apply this migration to production", self.sql)

    def test_only_admin_api_membership_is_revoked(self):
        self.assertIn(
            "revoke predyktor_admin_api from predyktor_ingestion_login_test",
            self.sql,
        )
        self.assertNotIn(
            "revoke predyktor_ingestion_provider_test from predyktor_ingestion_login_test",
            self.sql,
        )

    def test_preconditions_and_postconditions_fail_closed(self):
        self.assertIn("predyktor_ingestion_login_test", self.sql)
        self.assertIn("predyktor_admin_api", self.sql)
        self.assertIn("pg_has_role(", self.sql)
        self.assertIn("still inherits predyktor_admin_api", self.sql)
        self.assertIn("provider ingestion test membership was unexpectedly removed", self.sql)

    def test_migration_is_transactional(self):
        self.assertRegex(self.sql, re.compile(r"(?m)^begin;$"))
        self.assertRegex(self.sql, re.compile(r"(?m)^commit;$"))


if __name__ == "__main__":
    unittest.main()
