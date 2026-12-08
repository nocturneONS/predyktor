-- Allow the user API to approve a manually reviewed archive identity.
-- The API route is admin-authenticated; keep write access limited to provider identity links.
GRANT INSERT, UPDATE ON TABLE public.tennis_player_provider_ids TO predyktor_user_api;
GRANT USAGE, SELECT ON SEQUENCE public.tennis_player_provider_ids_id_seq TO predyktor_user_api;

GRANT UPDATE ON TABLE public.prediction_archive_identity_reviews TO predyktor_user_api;

-- The merge function performs a multi-table identity migration. Run it with its
-- owner privileges while retaining strict name/fact/conflict checks in the function.
ALTER FUNCTION public.admin_merge_player_into_archive_owner(uuid,text,uuid)
  SECURITY DEFINER;
ALTER FUNCTION public.admin_merge_player_into_archive_owner(uuid,text,uuid)
  SET search_path = public, pg_temp;
