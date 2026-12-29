-- 23.12.2026: powiadomienia na stronie „ktoś dał sowę” pokazują pseudonim; każdy może to u siebie wyłączyć.
ALTER TABLE app_private.user_settings ADD COLUMN IF NOT EXISTS show_votes boolean NOT NULL DEFAULT true;
GRANT UPDATE (show_votes) ON app_private.user_settings TO predyktor_user_api;
