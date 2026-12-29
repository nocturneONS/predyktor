-- 22.12.2026: rola Moderator czatu (niezależna od planu Free/VIP i roli admin). Nadaje i odbiera tylko admin, na czacie.
-- Moderator: usuwa wiadomości, banuje na czacie, ma kanał Mod. Zostaje na stałe, dopóki admin jej nie odbierze.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.chat_moderators (
  auth_user_id uuid PRIMARY KEY REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_private.chat_moderator_log (
  id bigserial PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('grant', 'revoke')),
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, DELETE ON app_private.chat_moderators TO predyktor_user_api;
GRANT INSERT ON app_private.chat_moderator_log TO predyktor_user_api;
GRANT USAGE ON SEQUENCE app_private.chat_moderator_log_id_seq TO predyktor_user_api;
GRANT SELECT ON app_private.chat_moderators, app_private.chat_moderator_log TO predyktor_admin_api;
COMMIT;
