BEGIN;
DROP FUNCTION IF EXISTS app_private.nickname_available(text);
DROP INDEX IF EXISTS app_private.user_profiles_display_name_ci;
CREATE OR REPLACE FUNCTION app_private.sync_user_profile(p_auth_user_id uuid, p_email text, p_display_name text)
 RETURNS TABLE(auth_user_id text, email text, display_name text, role text, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
#variable_conflict use_column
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
COMMIT;
