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
  reviewed_at INTEGER,
  sport TEXT NOT NULL DEFAULT 'tennis',
  -- Sieć informatorów (30.12.2026); w starszej bazie dopisuje je ensureSport.
  title_pl TEXT, weight INTEGER NOT NULL DEFAULT 1, story TEXT, mentions TEXT NOT NULL DEFAULT '[]', soon TEXT, score INTEGER NOT NULL DEFAULT 0, chosen INTEGER NOT NULL DEFAULT 0, ai TEXT
);
CREATE INDEX IF NOT EXISTS news_status ON news_items(status, fetched_at);
CREATE INDEX IF NOT EXISTS news_event ON news_items(event_id, status);

-- 22.12.2026: wpisy blogowe (tworzone też automatycznie przez NewsRpc przy pierwszym użyciu).
CREATE TABLE IF NOT EXISTS news_posts (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, lead TEXT NOT NULL DEFAULT '', body_md TEXT NOT NULL DEFAULT '',
  seo_title TEXT NOT NULL DEFAULT '', meta_description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
  cover_key TEXT, cover_alt TEXT, event_id TEXT, match_label TEXT, source_items TEXT NOT NULL DEFAULT '[]', ai_model TEXT,
  status TEXT NOT NULL DEFAULT 'draft', publish_at INTEGER, published_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS news_posts_status ON news_posts(status, publish_at);
-- Odczyty wpisów (25.12.2026): sama liczba na dzień, bez danych o czytelniku.
CREATE TABLE IF NOT EXISTS news_reads (post_id TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (post_id, day));
