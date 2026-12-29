from pathlib import Path
import os

import psycopg


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = (ROOT / "migrations/20261216_admin_test_rls_visibility.sql").read_text(encoding="utf-8")


def main() -> None:
    dsn = os.environ.get("TEST_DATABASE_URL")
    if not dsn:
        raise SystemExit("TEST_DATABASE_URL is required to run this migration integration test")
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("CREATE ROLE predyktor_admin_api NOLOGIN")
            cur.execute("CREATE ROLE predyktor_admin_test NOLOGIN")
            cur.execute("CREATE ROLE unrelated_test_role NOLOGIN")
            cur.execute("CREATE TABLE public.admin_rls_fixture (id integer PRIMARY KEY)")
            cur.execute("ALTER TABLE public.admin_rls_fixture ENABLE ROW LEVEL SECURITY")
            cur.execute(
                "CREATE POLICY admin_read ON public.admin_rls_fixture "
                "FOR SELECT TO predyktor_admin_api USING (true)"
            )
            cur.execute(
                "CREATE POLICY admin_update ON public.admin_rls_fixture "
                "FOR UPDATE TO predyktor_admin_api USING (true) WITH CHECK (true)"
            )
            cur.execute(
                "CREATE POLICY unrelated_read ON public.admin_rls_fixture "
                "FOR SELECT TO unrelated_test_role USING (true)"
            )
            cur.execute(
                "CREATE POLICY public_read ON public.admin_rls_fixture "
                "FOR SELECT TO PUBLIC USING (true)"
            )

            # The migration must add the dedicated test role to every policy
            # currently assigned to the admin API role, and nothing else.
            cur.execute(MIGRATION)
            cur.execute(MIGRATION)  # idempotency

            rows = cur.execute(
                "SELECT policyname, roles::text[] FROM pg_policies "
                "WHERE schemaname='public' AND tablename='admin_rls_fixture'"
            ).fetchall()
            policies = {name: set(roles) for name, roles in rows}
            expected = {"predyktor_admin_api", "predyktor_admin_test"}
            assert expected.issubset(policies["admin_read"]), policies
            assert expected.issubset(policies["admin_update"]), policies
            assert policies["unrelated_read"] == {"unrelated_test_role"}, policies
            assert policies["public_read"] == {"public"}, policies

            # If the dedicated test role is absent, the migration must be a no-op.
            cur.execute("ALTER POLICY admin_read ON public.admin_rls_fixture TO predyktor_admin_api")
            cur.execute("ALTER POLICY admin_update ON public.admin_rls_fixture TO predyktor_admin_api")
            cur.execute("DROP ROLE predyktor_admin_test")
            cur.execute(MIGRATION)
            rows = cur.execute(
                "SELECT policyname, roles::text[] FROM pg_policies "
                "WHERE schemaname='public' AND tablename='admin_rls_fixture'"
            ).fetchall()
            policies = {name: set(roles) for name, roles in rows}
            assert policies["admin_read"] == {"predyktor_admin_api"}, policies
            assert policies["admin_update"] == {"predyktor_admin_api"}, policies

    print("PASS: admin test RLS visibility migration, idempotency, and missing-role guard")


if __name__ == "__main__":
    main()
