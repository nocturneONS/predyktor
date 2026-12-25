-- 25.12.2026: kraj bukmacherów wybrany przez użytkownika (osobno od języka). NULL = jeszcze nie wybrał. Tylko dodaje kolumnę.
ALTER TABLE app_private.user_settings ADD COLUMN IF NOT EXISTS country text CHECK (country IS NULL OR country IN ('pl','fr'));
GRANT SELECT (country), UPDATE (country) ON app_private.user_settings TO predyktor_user_api;
