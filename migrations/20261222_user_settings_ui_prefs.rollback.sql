BEGIN;
REVOKE UPDATE (odds_format, theme) ON app_private.user_settings FROM predyktor_user_api;
ALTER TABLE app_private.user_settings DROP CONSTRAINT IF EXISTS user_settings_theme_check;
ALTER TABLE app_private.user_settings DROP CONSTRAINT IF EXISTS user_settings_odds_format_check;
ALTER TABLE app_private.user_settings DROP COLUMN IF EXISTS theme, DROP COLUMN IF EXISTS odds_format;
COMMIT;
