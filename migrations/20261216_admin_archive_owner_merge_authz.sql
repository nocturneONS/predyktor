-- Harden the archive-owner player merge entry point.
--
-- The original function is SECURITY DEFINER and had the default PUBLIC EXECUTE
-- privilege. Keep its implementation private and expose a guarded wrapper that
-- verifies the actor is an active admin. The wrapper preserves the API signature
-- used by the admin User API route.
--
-- This migration does not execute any player merges.

ALTER FUNCTION public.admin_merge_player_into_archive_owner(uuid,text,uuid)
  RENAME TO admin_merge_player_into_archive_owner_unchecked;

REVOKE ALL ON FUNCTION
  public.admin_merge_player_into_archive_owner_unchecked(uuid,text,uuid)
  FROM PUBLIC;

CREATE FUNCTION public.admin_merge_player_into_archive_owner(
  p_duplicate_player_id uuid,
  p_archive_player_id text,
  p_actor_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $function$
BEGIN
  IF p_actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM app_private.user_profiles
     WHERE auth_user_id = p_actor_user_id
       AND role = 'admin'
       AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  RETURN public.admin_merge_player_into_archive_owner_unchecked(
    p_duplicate_player_id,
    p_archive_player_id,
    p_actor_user_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION
  public.admin_merge_player_into_archive_owner(uuid,text,uuid)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.admin_merge_player_into_archive_owner(uuid,text,uuid)
  TO predyktor_user_api;
