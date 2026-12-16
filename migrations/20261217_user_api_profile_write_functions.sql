-- PREDYKTOR user API least-privilege profile writes.
-- Apply first to the isolated staging Neon branch and verify before production rollout.

BEGIN;

CREATE OR REPLACE FUNCTION app_private.sync_user_profile(
  p_auth_user_id uuid,
  p_email text,
  p_display_name text
)
RETURNS TABLE (
  auth_user_id text,
  email text,
  display_name text,
  role text,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private
AS $function$
BEGIN
  RETURN QUERY
  INSERT INTO app_private.user_profiles AS profile
    (auth_user_id, email, display_name)
  VALUES
    (p_auth_user_id, COALESCE(p_email, ''), NULLIF(pg_catalog.btrim(p_display_name), ''))
  ON CONFLICT (auth_user_id) DO UPDATE
    SET email = EXCLUDED.email,
        display_name = COALESCE(EXCLUDED.display_name, profile.display_name),
        updated_at = pg_catalog.now()
  RETURNING profile.auth_user_id::text, profile.email::text,
            profile.display_name::text, profile.role::text, profile.status::text;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.update_user_display_name(
  p_auth_user_id uuid,
  p_display_name text
)
RETURNS TABLE (
  auth_user_id text,
  email text,
  display_name text,
  role text,
  status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, app_private
AS $function$
  UPDATE app_private.user_profiles AS profile
  SET display_name = NULLIF(pg_catalog.btrim(p_display_name), ''),
      updated_at = pg_catalog.now()
  WHERE profile.auth_user_id = p_auth_user_id
  RETURNING profile.auth_user_id::text, profile.email::text,
            profile.display_name::text, profile.role::text, profile.status::text
$function$;

REVOKE ALL ON FUNCTION app_private.sync_user_profile(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.update_user_display_name(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.sync_user_profile(uuid, text, text) FROM predyktor_user_api_test;
REVOKE ALL ON FUNCTION app_private.update_user_display_name(uuid, text) FROM predyktor_user_api_test;

GRANT EXECUTE ON FUNCTION app_private.sync_user_profile(uuid, text, text)
  TO predyktor_user_api, predyktor_user_api_test;
GRANT EXECUTE ON FUNCTION app_private.update_user_display_name(uuid, text)
  TO predyktor_user_api, predyktor_user_api_test;

REVOKE INSERT, UPDATE ON TABLE app_private.user_profiles FROM predyktor_user_api_test;

REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner(uuid, text, uuid)
  FROM predyktor_user_api_test;

COMMIT;
