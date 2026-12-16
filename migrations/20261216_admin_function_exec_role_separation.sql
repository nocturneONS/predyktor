-- Apply only after predyktor_admin_api exists, has been granted its
-- explicit table-level privileges, and the production User API is using
-- NEON_ADMIN_DATABASE_URL for all /admin/* routes.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_admin_api') THEN
    RAISE EXCEPTION 'predyktor_admin_api must be provisioned before applying this migration';
  END IF;
END
$migration$;

REVOKE EXECUTE ON FUNCTION public.admin_merge_player_archive_scope_collision(text,uuid) FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner(uuid,text,uuid) FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.admin_merge_tennis_events(uuid,uuid,uuid) FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.admin_merge_tennis_events_by_identity(uuid,uuid,uuid) FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.admin_resolve_event_match_review(bigint,uuid,uuid,text,text,uuid,text) FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.admin_update_event_match_review(bigint,text,text,text,uuid,text) FROM predyktor_user_api;

GRANT EXECUTE ON FUNCTION public.admin_merge_player_archive_scope_collision(text,uuid) TO predyktor_admin_api;
GRANT EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner(uuid,text,uuid) TO predyktor_admin_api;
GRANT EXECUTE ON FUNCTION public.admin_merge_tennis_events(uuid,uuid,uuid) TO predyktor_admin_api;
GRANT EXECUTE ON FUNCTION public.admin_merge_tennis_events_by_identity(uuid,uuid,uuid) TO predyktor_admin_api;
GRANT EXECUTE ON FUNCTION public.admin_resolve_event_match_review(bigint,uuid,uuid,text,text,uuid,text) TO predyktor_admin_api;
GRANT EXECUTE ON FUNCTION public.admin_update_event_match_review(bigint,text,text,text,uuid,text) TO predyktor_admin_api;

-- Defense-in-depth: the unchecked implementation must never be callable by
-- application roles. Keep EXECUTE only for the function owner.
REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner_unchecked(uuid,text,uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner_unchecked(uuid,text,uuid) FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner_unchecked(uuid,text,uuid) FROM predyktor_admin_api;
