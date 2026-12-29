-- Apply only after the Worker version using the profile functions is deployed.
-- This migration removes direct profile writes from ordinary User API roles.

BEGIN;

REVOKE INSERT, UPDATE ON TABLE app_private.user_profiles
  FROM predyktor_user_api;
REVOKE INSERT (auth_user_id, email, display_name),
       UPDATE (email, display_name, updated_at)
  ON TABLE app_private.user_profiles
  FROM predyktor_user_api;

REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner(uuid, text, uuid)
  FROM predyktor_user_api;

-- predyktor_user_api_test exists only on staging; lock it down only where present.
DO $test_role$
BEGIN
  IF to_regrole('predyktor_user_api_test') IS NOT NULL THEN
    REVOKE INSERT, UPDATE ON TABLE app_private.user_profiles FROM predyktor_user_api_test;
    REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner(uuid, text, uuid) FROM predyktor_user_api_test;
  END IF;
END
$test_role$;

COMMIT;
