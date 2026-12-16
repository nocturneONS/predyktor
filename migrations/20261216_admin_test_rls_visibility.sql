-- Keep staging's dedicated admin test group aligned with every admin RLS policy.
-- Production remains unchanged when predyktor_admin_test is not provisioned there.
DO $migration$
DECLARE
  policy_row record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_admin_test') THEN
    FOR policy_row IN
      SELECT schemaname, tablename, policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND 'predyktor_admin_api' = ANY(roles)
    LOOP
      EXECUTE format(
        'ALTER POLICY %I ON %I.%I TO predyktor_admin_api, predyktor_admin_test',
        policy_row.policyname,
        policy_row.schemaname,
        policy_row.tablename
      );
    END LOOP;
  END IF;
END
$migration$;
