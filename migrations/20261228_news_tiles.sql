-- Dashboard (właściciel, 28.12.2026, 17:01): każdy wybiera, które kategorie newsów widzi obok „Wszystkich”. Wybór zapisany na koncie.
ALTER TABLE app_private.user_settings ADD COLUMN IF NOT EXISTS news_tiles text[] NOT NULL DEFAULT '{}';
GRANT UPDATE (news_tiles) ON app_private.user_settings TO predyktor_user_api;
