-- Run after migrations/20261216_user_api_least_privilege.sql.
-- This is a read-only privilege assertion script; it performs no DML.
DO $assertions$
BEGIN
  IF NOT has_table_privilege('predyktor_user_api','app_private.user_profiles','SELECT')
     OR has_table_privilege('predyktor_user_api','app_private.user_profiles','INSERT')
     OR has_column_privilege('predyktor_user_api','app_private.user_profiles','role','INSERT')
     OR has_column_privilege('predyktor_user_api','app_private.user_profiles','status','INSERT')
     OR has_column_privilege('predyktor_user_api','app_private.user_profiles','role','UPDATE')
     OR has_column_privilege('predyktor_user_api','app_private.user_profiles','status','UPDATE')
     OR NOT has_column_privilege('predyktor_user_api','app_private.user_profiles','display_name','UPDATE')
  THEN
    RAISE EXCEPTION 'User API profile privilege boundary failed';
  END IF;

  IF NOT has_table_privilege('predyktor_user_api','app_private.user_settings','SELECT')
     OR has_table_privilege('predyktor_user_api','app_private.user_settings','INSERT')
     OR has_column_privilege('predyktor_user_api','app_private.user_settings','auth_user_id','UPDATE')
     OR NOT has_column_privilege('predyktor_user_api','app_private.user_settings','locale','UPDATE')
     OR NOT has_column_privilege('predyktor_user_api','app_private.user_settings','timezone','UPDATE')
     OR NOT has_column_privilege('predyktor_user_api','app_private.user_settings','email_notifications','UPDATE')
  THEN
    RAISE EXCEPTION 'User API settings privilege boundary failed';
  END IF;

  IF has_table_privilege('predyktor_user_api','app_private.published_tip_reactions','INSERT')
     OR has_column_privilege('predyktor_user_api','app_private.published_tip_reactions','created_at','INSERT')
     OR NOT has_column_privilege('predyktor_user_api','app_private.published_tip_reactions','tip_id','INSERT')
     OR NOT has_table_privilege('predyktor_user_api','app_private.published_tip_reactions','DELETE')
  THEN
    RAISE EXCEPTION 'User API reaction privilege boundary failed';
  END IF;

  IF has_table_privilege('predyktor_user_api','app_private.user_favorites','SELECT')
     OR has_table_privilege('predyktor_user_api','app_private.user_coupons','SELECT')
     OR has_table_privilege('predyktor_user_api','public.predictions','SELECT')
     OR has_table_privilege('predyktor_user_api','public.admin_event_match_reviews','SELECT')
     OR has_table_privilege('predyktor_user_api','public.tennis_player_aliases','UPDATE')
     OR has_function_privilege('predyktor_user_api','public.tennis_player_has_archive_identity(uuid)','EXECUTE')
     OR has_function_privilege('predyktor_user_api','public.tennis_player_surname_key(text)','EXECUTE')
  THEN
    RAISE EXCEPTION 'User API legacy/admin privilege revocation failed';
  END IF;
END
$assertions$;
