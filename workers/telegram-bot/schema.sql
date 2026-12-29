-- D1 predyktor-alerts: stan bota Telegram (alerty Owltips).
-- Nie przechowujemy numeru telefonu, nazwy ani profilu Telegrama — tylko chat_id.
CREATE TABLE IF NOT EXISTS link_codes (
  code TEXT PRIMARY KEY,
  auth_user_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  is_owner INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS subscriptions (
  auth_user_id TEXT PRIMARY KEY,
  chat_id TEXT,
  plan TEXT NOT NULL DEFAULT 'free',
  is_owner INTEGER NOT NULL DEFAULT 0,
  prefs TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  linked_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_chat ON subscriptions(chat_id) WHERE chat_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS sent (
  auth_user_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (auth_user_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS sent_by_day ON sent(auth_user_id, kind, sent_at);
CREATE TABLE IF NOT EXISTS bot_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
