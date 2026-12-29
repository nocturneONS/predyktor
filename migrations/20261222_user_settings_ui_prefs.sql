-- 22.12.2026: preferencje interfejsu przypisane do konta (wcześniej tylko localStorage przeglądarki).
-- Format kursów i motyw; strefa czasowa i język już są w user_settings.
BEGIN;
ALTER TABLE app_private.user_settings
  ADD COLUMN IF NOT EXISTS odds_format text NOT NULL DEFAULT 'dec',
  ADD COLUMN IF NOT EXISTS theme text NULL;
ALTER TABLE app_private.user_settings DROP CONSTRAINT IF EXISTS user_settings_odds_format_check;
ALTER TABLE app_private.user_settings ADD CONSTRAINT user_settings_odds_format_check CHECK (odds_format IN ('dec', 'frac', 'american'));
ALTER TABLE app_private.user_settings DROP CONSTRAINT IF EXISTS user_settings_theme_check;
ALTER TABLE app_private.user_settings ADD CONSTRAINT user_settings_theme_check CHECK (theme IS NULL OR theme IN ('light', 'dark'));
GRANT SELECT (odds_format, theme) ON app_private.user_settings TO predyktor_user_api;
GRANT UPDATE (odds_format, theme) ON app_private.user_settings TO predyktor_user_api;
COMMIT;
