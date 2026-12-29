-- 25.12.2026, 22:12 (decyzja właściciela): rola Redaktor. Niezależna od Moderatora (można mieć obie), daje panel „Redakcja”.
-- Redaktor i Moderator mają Premium z samej roli (liczy to User API), bez wpisu w user_entitlements.
-- Nadaje i odbiera tylko admin: Panel admina → Użytkownicy. Tam też od teraz rola Moderator, stąd dodatkowe prawa predyktor_admin_api.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.editors (
  auth_user_id uuid PRIMARY KEY REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);
-- Usunięcie konta (delete_own_account) kasuje wpisy o tej osobie kaskadowo, a jej działania zostawia bez identyfikatora.
CREATE TABLE IF NOT EXISTS app_private.editor_log (
  id bigserial PRIMARY KEY,
  auth_user_id uuid NOT NULL REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('grant', 'revoke')),
  actor_id uuid REFERENCES app_private.user_profiles(auth_user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON app_private.editors, app_private.editor_log FROM PUBLIC;
GRANT SELECT ON app_private.editors TO predyktor_user_api;
GRANT SELECT, INSERT, DELETE ON app_private.editors TO predyktor_admin_api;
GRANT SELECT, INSERT ON app_private.editor_log TO predyktor_admin_api;
GRANT USAGE ON SEQUENCE app_private.editor_log_id_seq TO predyktor_admin_api;
GRANT INSERT, DELETE ON app_private.chat_moderators TO predyktor_admin_api;
GRANT INSERT ON app_private.chat_moderator_log TO predyktor_admin_api;
GRANT USAGE ON SEQUENCE app_private.chat_moderator_log_id_seq TO predyktor_admin_api;
COMMIT;
