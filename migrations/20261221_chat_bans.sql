-- 2026-12-21 (20:31): bany na czacie (tylko pisanie), nakładane przez admina na określoną liczbę godzin.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.chat_bans (
  auth_user_id uuid PRIMARY KEY REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  banned_until timestamptz NOT NULL,
  banned_by uuid NOT NULL,
  hours integer NOT NULL CHECK (hours BETWEEN 1 AND 8760),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_private.chat_ban_log (
  id bigserial PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  banned_until timestamptz NOT NULL,
  banned_by uuid NOT NULL,
  hours integer NOT NULL,
  channel text,
  message_text text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON app_private.chat_bans TO predyktor_user_api;
GRANT INSERT ON app_private.chat_ban_log TO predyktor_user_api;
GRANT USAGE ON SEQUENCE app_private.chat_ban_log_id_seq TO predyktor_user_api;
COMMIT;
