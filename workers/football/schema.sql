-- D1 predyktor-football: kalendarz i kursy piłkarskie (osobno od tenisa w Neon).
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, league TEXT NOT NULL, tournament TEXT NOT NULL,
  start_ms INTEGER NOT NULL, home TEXT NOT NULL, away TEXT NOT NULL,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, last_checked INTEGER, next_check INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS matches_due ON matches(next_check, start_ms);
-- Kurs bieżący i pierwszy zobaczony (punkt odniesienia dla monitoringu spadków).
CREATE TABLE IF NOT EXISTS odds (
  match_id TEXT NOT NULL, pick TEXT NOT NULL, price REAL NOT NULL, active INTEGER NOT NULL,
  open_price REAL NOT NULL, open_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, checked_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, pick)
);
-- Tylko zmiany kursu, nie każdy odczyt.
CREATE TABLE IF NOT EXISTS odds_history (match_id TEXT NOT NULL, pick TEXT NOT NULL, price REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (match_id, pick, at));
CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL);
