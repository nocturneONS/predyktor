-- Rollback: przywraca zmianę pseudonimu (funkcje z 20261221_unique_nicknames.sql) i zdejmuje ograniczenie formatu.
BEGIN;
ALTER TABLE app_private.user_profiles DROP CONSTRAINT IF EXISTS user_profiles_display_name_format;
CREATE OR REPLACE FUNCTION app_private.update_user_display_name(p_auth_user_id uuid, p_display_name text)
 RETURNS TABLE(auth_user_id text, email text, display_name text, role text, status text)
 LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog', 'app_private'
AS $function$
  UPDATE app_private.user_profiles AS profile
  SET display_name = NULLIF(pg_catalog.btrim(p_display_name), ''), updated_at = pg_catalog.now()
  WHERE profile.auth_user_id = p_auth_user_id
  RETURNING profile.auth_user_id::text, profile.email::text,
            profile.display_name::text, profile.role::text, profile.status::text
$function$;
COMMIT;
-- sync_user_profile: zastosuj ponownie definicję z 20261221_unique_nicknames.sql.
