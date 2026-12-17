-- P0-C production-only login membership hardening.
-- Never commit database credentials. Provision LOGIN roles through the approved
-- Neon role workflow before applying this migration.
-- Preconditions:
--   1. Take a fresh production snapshot and prove restore on a disposable branch.
--   2. Apply provider NOLOGIN group-role and guarded-function prerequisites.
--   3. Apply the reviewed provider RLS/grant migration including *_login_prod CASE aliases.
--   4. Create each *_login_prod LOGIN via Neon, with a unique secret.
-- Apply on production only in the approved rollout window.
-- No Worker/Hyperdrive cutover is performed by this SQL file.

DO $preflight$
DECLARE
  pair record;
  login_oid oid;
  group_oid oid;
  elevated boolean;
BEGIN
  FOR pair IN
    SELECT * FROM (VALUES
      ('predyktor_sts_ingest_login_prod','predyktor_sts_ingest'),
      ('predyktor_betfan_ingest_login_prod','predyktor_betfan_ingest'),
      ('predyktor_efortuna_ingest_login_prod','predyktor_efortuna_ingest'),
      ('predyktor_lvbet_ingest_login_prod','predyktor_lvbet_ingest'),
      ('predyktor_superbet_ingest_login_prod','predyktor_superbet_ingest'),
      ('predyktor_betclic_ingest_login_prod','predyktor_betclic_ingest')
    ) AS roles(login_name,group_name)
  LOOP
    SELECT oid INTO login_oid FROM pg_roles WHERE rolname=pair.login_name;
    SELECT oid INTO group_oid FROM pg_roles WHERE rolname=pair.group_name;
    IF login_oid IS NULL OR group_oid IS NULL THEN
      RAISE EXCEPTION 'required provider login/group missing: % / %', pair.login_name, pair.group_name;
    END IF;
    SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
      INTO elevated FROM pg_roles WHERE oid=login_oid;
    IF NOT (SELECT rolcanlogin FROM pg_roles WHERE oid=login_oid) OR elevated THEN
      RAISE EXCEPTION 'provider login has unsafe role attributes: %', pair.login_name;
    END IF;
    IF (SELECT rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
        FROM pg_roles WHERE oid=group_oid) THEN
      RAISE EXCEPTION 'provider group has unsafe role attributes: %', pair.group_name;
    END IF;
  END LOOP;
END
$preflight$;

ALTER ROLE predyktor_sts_ingest_login_prod INHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
ALTER ROLE predyktor_betfan_ingest_login_prod INHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
ALTER ROLE predyktor_efortuna_ingest_login_prod INHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
ALTER ROLE predyktor_lvbet_ingest_login_prod INHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
ALTER ROLE predyktor_superbet_ingest_login_prod INHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
ALTER ROLE predyktor_betclic_ingest_login_prod INHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;

GRANT predyktor_sts_ingest TO predyktor_sts_ingest_login_prod WITH INHERIT TRUE, SET FALSE;
GRANT predyktor_betfan_ingest TO predyktor_betfan_ingest_login_prod WITH INHERIT TRUE, SET FALSE;
GRANT predyktor_efortuna_ingest TO predyktor_efortuna_ingest_login_prod WITH INHERIT TRUE, SET FALSE;
GRANT predyktor_lvbet_ingest TO predyktor_lvbet_ingest_login_prod WITH INHERIT TRUE, SET FALSE;
GRANT predyktor_superbet_ingest TO predyktor_superbet_ingest_login_prod WITH INHERIT TRUE, SET FALSE;
GRANT predyktor_betclic_ingest TO predyktor_betclic_ingest_login_prod WITH INHERIT TRUE, SET FALSE;

-- Remove any direct grants accidentally introduced while provisioning LOGINs.
-- Provider privileges flow only through their one matching group membership.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;

-- Neon role provisioning may add these principals to neondb_owner's default
-- ACLs. Prevent future owner-created objects from granting direct privileges.
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  REVOKE ALL ON TABLES FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA app_private
  REVOKE ALL ON TABLES FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA app_private
  REVOKE ALL ON SEQUENCES FROM
  predyktor_sts_ingest_login_prod, predyktor_betfan_ingest_login_prod,
  predyktor_efortuna_ingest_login_prod, predyktor_lvbet_ingest_login_prod,
  predyktor_superbet_ingest_login_prod, predyktor_betclic_ingest_login_prod;

DO $verify$
DECLARE
  pair record;
  login_oid oid;
  group_oid oid;
  member_count integer;
  set_role_enabled boolean;
  other record;
BEGIN
  FOR pair IN
    SELECT * FROM (VALUES
      ('predyktor_sts_ingest_login_prod','predyktor_sts_ingest'),
      ('predyktor_betfan_ingest_login_prod','predyktor_betfan_ingest'),
      ('predyktor_efortuna_ingest_login_prod','predyktor_efortuna_ingest'),
      ('predyktor_lvbet_ingest_login_prod','predyktor_lvbet_ingest'),
      ('predyktor_superbet_ingest_login_prod','predyktor_superbet_ingest'),
      ('predyktor_betclic_ingest_login_prod','predyktor_betclic_ingest')
    ) AS roles(login_name,group_name)
  LOOP
    SELECT oid INTO login_oid FROM pg_roles WHERE rolname=pair.login_name;
    SELECT oid INTO group_oid FROM pg_roles WHERE rolname=pair.group_name;
    SELECT count(*) INTO member_count FROM pg_auth_members WHERE member=login_oid;
    SELECT set_option INTO set_role_enabled FROM pg_auth_members WHERE member=login_oid AND roleid=group_oid;
    IF member_count <> 1 OR NOT pg_has_role(login_oid, group_oid, 'USAGE')
       OR COALESCE(set_role_enabled, true) THEN
      RAISE EXCEPTION 'provider login must inherit exactly its own group and cannot SET ROLE: %', pair.login_name;
    END IF;
    IF pg_has_role(login_oid, 'predyktor_user_api', 'USAGE')
       OR pg_has_role(login_oid, 'neondb_owner', 'USAGE')
       OR pg_has_role(login_oid, 'cloud_admin', 'USAGE') THEN
      RAISE EXCEPTION 'provider login inherits a privileged non-provider role: %', pair.login_name;
    END IF;
    FOR other IN
      SELECT rolname FROM pg_roles
      WHERE rolname IN (
        'predyktor_sts_ingest','predyktor_betfan_ingest','predyktor_efortuna_ingest',
        'predyktor_lvbet_ingest','predyktor_superbet_ingest','predyktor_betclic_ingest'
      ) AND rolname <> pair.group_name
    LOOP
      IF pg_has_role(login_oid, other.rolname, 'USAGE') THEN
        RAISE EXCEPTION 'provider login inherits cross-provider role %: %', other.rolname, pair.login_name;
      END IF;
    END LOOP;
  END LOOP;
END
$verify$;
