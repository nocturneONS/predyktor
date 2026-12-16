-- Keep staging's dedicated admin test group aligned with the admin RLS policies.
-- Production remains unchanged when predyktor_admin_test is not provisioned there.
DO $migration$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_admin_test') THEN
    ALTER POLICY admin_api_event_match_reviews_read
      ON public.admin_event_match_reviews
      TO predyktor_admin_api, predyktor_admin_test;

    ALTER POLICY admin_api_player_identity_read
      ON public.tennis_player_identity_review
      TO predyktor_admin_api, predyktor_admin_test;

    ALTER POLICY admin_api_player_identity_update
      ON public.tennis_player_identity_review
      TO predyktor_admin_api, predyktor_admin_test;
  END IF;
END
$migration$;
