BEGIN;
REVOKE INSERT, DELETE ON app_private.chat_moderators FROM predyktor_admin_api;
REVOKE INSERT ON app_private.chat_moderator_log FROM predyktor_admin_api;
REVOKE USAGE ON SEQUENCE app_private.chat_moderator_log_id_seq FROM predyktor_admin_api;
DROP TABLE IF EXISTS app_private.editor_log;
DROP TABLE IF EXISTS app_private.editors;
COMMIT;
