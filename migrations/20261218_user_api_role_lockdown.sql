-- Apply only after the Worker version using the profile functions is deployed.
-- This migration removes direct profile writes from ordinary User API roles.

BEGIN;

REVOKE INSERT, UPDATE ON TABLE app_private.user_profiles
  FROM predyktor_user_api_test;
REVOKE INSERT, UPDATE ON TABLE app_private.user_profiles
  FROM predyktor_user_api;
REVOKE INSERT (auth_user_id, email, display_name),
       UPDATE (email, display_name, updated_at)
  ON TABLE app_private.user_profiles
  FROM predyktor_user_api;

REVOKE EXECUTE ON FUNCTION public.admin_merge_player_into_archive_owner(uuid, text, uuid)
  FROM predyktor_user_api_test, predyktor_user_api;

COMMIT;
