-- D1 predyktor-news: kolejka i opublikowane informacje prasowe.
-- description (z RSS) służy tylko adminowi w kolejce i nie jest publikowany.
CREATE TABLE IF NOT EXISTS news_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  published_at TEXT,
  fetched_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  suggested_type TEXT,
  candidates TEXT NOT NULL DEFAULT '[]',
  type TEXT,
  summary TEXT,
  event_id TEXT,
  match_label TEXT,
  event_start TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER
);
CREATE INDEX IF NOT EXISTS news_status ON news_items(status, fetched_at);
CREATE INDEX IF NOT EXISTS news_event ON news_items(event_id, status);
