-- 2026-12-21: pseudonimy (czat live, ranking). Unikalne bez względu na wielkość liter.
-- Pseudonim zajęty przez inne konto przy synchronizacji profilu nie jest zapisywany
-- (konto zostaje bez pseudonimu i aplikacja prosi o wybór innego).
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS user_profiles_display_name_ci
  ON app_private.user_profiles (pg_catalog.lower(display_name))
  WHERE display_name IS NOT NULL;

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
  IF v_name IS NOT NULL AND EXISTS (
    SELECT 1 FROM app_private.user_profiles p
    WHERE pg_catalog.lower(p.display_name) = pg_catalog.lower(v_name) AND p.auth_user_id <> p_auth_user_id
  ) THEN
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

-- Dostępność pseudonimu przy rejestracji (zwraca tylko tak/nie, bez danych kont).
CREATE OR REPLACE FUNCTION app_private.nickname_available(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
  SELECT NOT EXISTS (
    SELECT 1 FROM app_private.user_profiles p
    WHERE pg_catalog.lower(p.display_name) = pg_catalog.lower(pg_catalog.btrim(p_name))
  )
$function$;
REVOKE ALL ON FUNCTION app_private.nickname_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.nickname_available(text) TO predyktor_user_api;

COMMIT;
