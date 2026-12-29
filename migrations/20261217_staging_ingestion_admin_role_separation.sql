-- Staging-only correction for the shared ingestion test login.
-- The login intentionally inherits provider-ingestion test groups, but must
-- never inherit the separate Admin API role or its privileged functions.
-- Do not apply this migration to production: this is a staging test principal.

BEGIN;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_ingestion_login_test'
  ) THEN
    RAISE EXCEPTION 'Expected staging role predyktor_ingestion_login_test is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_admin_api'
  ) THEN
    RAISE EXCEPTION 'Expected staging role predyktor_admin_api is missing';
  END IF;
END
$migration$;

-- Remove only the accidental admin inheritance. Provider test memberships
-- and the dedicated ingestion-provider group are intentionally preserved.
REVOKE predyktor_admin_api FROM predyktor_ingestion_login_test;

DO $verification$
BEGIN
  IF pg_has_role(
    'predyktor_ingestion_login_test',
    'predyktor_admin_api',
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'Ingestion test login still inherits predyktor_admin_api';
  END IF;

  IF NOT pg_has_role(
    'predyktor_ingestion_login_test',
    'predyktor_ingestion_provider_test',
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'Provider ingestion test membership was unexpectedly removed';
  END IF;
END
$verification$;

COMMIT;
