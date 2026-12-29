-- 2026-12-21 (20:25): pseudonim tylko z liter A–Z/a–z i cyfr (3–24), ustawiany raz — bez zmiany.
BEGIN;

CREATE OR REPLACE FUNCTION app_private.update_user_display_name(p_auth_user_id uuid, p_display_name text)
 RETURNS TABLE(auth_user_id text, email text, display_name text, role text, status text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
  UPDATE app_private.user_profiles AS profile
  SET display_name = pg_catalog.btrim(p_display_name),
      updated_at = pg_catalog.now()
  WHERE profile.auth_user_id = p_auth_user_id
    AND profile.display_name IS NULL
    AND pg_catalog.btrim(p_display_name) ~ '^[A-Za-z0-9]{3,24}$'
  RETURNING profile.auth_user_id::text, profile.email::text,
            profile.display_name::text, profile.role::text, profile.status::text
$function$;

CREATE OR REPLACE FUNCTION app_private.sync_user_profile(p_auth_user_id uuid, p_email text, p_display_name text)
 RETURNS TABLE(auth_user_id text, email text, display_name text, role text, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
#variable_conflict use_column
DECLARE
  v_name text := NULLIF(pg_catalog.btrim(p_display_name), '');
BEGIN
  IF v_name IS NOT NULL AND (v_name !~ '^[A-Za-z0-9]{3,24}$' OR EXISTS (
    SELECT 1 FROM app_private.user_profiles p
    WHERE pg_catalog.lower(p.display_name) = pg_catalog.lower(v_name) AND p.auth_user_id <> p_auth_user_id
  )) THEN
    v_name := NULL;
  END IF;
  RETURN QUERY
  INSERT INTO app_private.user_profiles AS profile
    (auth_user_id, email, display_name)
  VALUES
    (p_auth_user_id, COALESCE(p_email, ''), v_name)
  ON CONFLICT (auth_user_id) DO UPDATE
    SET email = EXCLUDED.email,
        display_name = COALESCE(profile.display_name, EXCLUDED.display_name),
        updated_at = pg_catalog.now()
  RETURNING profile.auth_user_id::text, profile.email::text,
            profile.display_name::text, profile.role::text, profile.status::text;
END;
$function$;

ALTER TABLE app_private.user_profiles DROP CONSTRAINT IF EXISTS user_profiles_display_name_format;
ALTER TABLE app_private.user_profiles ADD CONSTRAINT user_profiles_display_name_format
  CHECK (display_name IS NULL OR display_name ~ '^[A-Za-z0-9]{3,24}$');

COMMIT;
