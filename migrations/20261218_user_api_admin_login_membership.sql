-- P0-D production User/Admin API principal separation.
-- PRECONDITIONS: reviewed and applied P0-C provider role/RLS migration;
-- predyktor_admin_api exists; dedicated login was created through Neon API;
-- this migration is rehearsed on a production restore branch first.
-- This file intentionally does not create, password, or expose a login secret.

BEGIN;

DO $check$
BEGIN
  IF to_regrole('predyktor_admin_api') IS NULL THEN
    RAISE EXCEPTION 'P0-D prerequisite missing: predyktor_admin_api role';
  END IF;
  IF to_regrole('predyktor_admin_api_login_prod') IS NULL THEN
    RAISE EXCEPTION 'Create predyktor_admin_api_login_prod through Neon API before applying';
  END IF;
END;
$check$;

-- neondb_owner cannot ALTER the SUPERUSER attribute (42501, found in P0-C rehearsal);
-- create the login without elevated attributes and only ensure INHERIT here.
ALTER ROLE predyktor_admin_api_login_prod INHERIT;

-- Remove direct grants: all effective admin capability must arrive through
-- the reviewed NOLOGIN group, never through an overprivileged login principal.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public, app_private
  FROM predyktor_admin_api_login_prod;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public, app_private
  FROM predyktor_admin_api_login_prod;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, app_private
  FROM predyktor_admin_api_login_prod;
REVOKE ALL PRIVILEGES ON SCHEMA public, app_private
  FROM predyktor_admin_api_login_prod;

GRANT predyktor_admin_api TO predyktor_admin_api_login_prod
  WITH INHERIT TRUE, SET FALSE;

DO $assert$
DECLARE
  membership_count integer;
  admin_usage boolean;
  can_set_admin boolean;
BEGIN
  SELECT count(*) INTO membership_count
  FROM pg_auth_members m
  JOIN pg_roles member ON member.oid = m.member
  JOIN pg_roles granted ON granted.oid = m.roleid
  WHERE member.rolname = 'predyktor_admin_api_login_prod'
    AND granted.rolname <> 'predyktor_admin_api';
  IF membership_count <> 0 THEN
    RAISE EXCEPTION 'Admin API login has unexpected role memberships';
  END IF;

  SELECT pg_has_role('predyktor_admin_api_login_prod', 'predyktor_admin_api', 'USAGE'),
         pg_has_role('predyktor_admin_api_login_prod', 'predyktor_admin_api', 'SET')
    INTO admin_usage, can_set_admin;
  IF NOT admin_usage OR can_set_admin THEN
    RAISE EXCEPTION 'Admin login must inherit admin grants without SET ROLE';
  END IF;
END;
$assert$;

COMMIT;
