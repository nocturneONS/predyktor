-- Staging-only: Hyperdrive uses transaction pooling and resets session state
-- after each query. These dedicated logins must inherit exactly one provider
-- group so Worker queries do not depend on session-level SET ROLE.
-- Never apply this migration to production; production logins require their own
-- approved role and credential rollout.
BEGIN;

DO $migration$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('predyktor_sts_ingest_login_stg', 'predyktor_sts_ingest'),
      ('predyktor_betfan_ingest_login_stg', 'predyktor_betfan_ingest'),
      ('predyktor_efortuna_ingest_login_stg', 'predyktor_efortuna_ingest'),
      ('predyktor_lvbet_ingest_login_stg', 'predyktor_lvbet_ingest'),
      ('predyktor_superbet_ingest_login_stg', 'predyktor_superbet_ingest'),
      ('predyktor_betclic_ingest_login_stg', 'predyktor_betclic_ingest')
    ) AS roles(login_role, provider_role)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = item.login_role AND rolcanlogin) THEN
      RAISE EXCEPTION 'Expected staging login % is missing', item.login_role;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = item.provider_role AND NOT rolcanlogin) THEN
      RAISE EXCEPTION 'Expected provider group % is missing', item.provider_role;
    END IF;

    EXECUTE format('ALTER ROLE %I INHERIT', item.login_role);
    EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', item.provider_role, item.login_role);

    IF NOT pg_has_role(item.login_role, item.provider_role, 'USAGE') THEN
      RAISE EXCEPTION 'Staging login % does not inherit %', item.login_role, item.provider_role;
    END IF;
  END LOOP;
END
$migration$;

COMMIT;
