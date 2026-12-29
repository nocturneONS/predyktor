-- Statystyki strony (25.12.2026), D1 predyktor-site-stats. Bez cookies, bez adresów IP i bez identyfikatorów kont.
CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, salt TEXT, hits INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, day TEXT NOT NULL, visitor TEXT NOT NULL, started INTEGER NOT NULL, last INTEGER NOT NULL,
  country TEXT, city TEXT, source TEXT NOT NULL, campaign TEXT, landing TEXT NOT NULL, device TEXT NOT NULL, browser TEXT NOT NULL, os TEXT NOT NULL, lang TEXT, plan TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS visits_visitor ON visits(visitor, last);
CREATE INDEX IF NOT EXISTS visits_day ON visits(day);
CREATE TABLE IF NOT EXISTS views (id INTEGER PRIMARY KEY, visit INTEGER NOT NULL, day TEXT NOT NULL, section TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, ms INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS views_day ON views(day);
-- 27.12.2026 (etap 10): jaki sport kogoś interesuje (otwarty typ, ranking albo filtr sekcji). Bez osoby, tylko przy wyświetleniu.
CREATE TABLE IF NOT EXISTS sports (view INTEGER NOT NULL, sport TEXT NOT NULL, day TEXT NOT NULL, section TEXT NOT NULL, PRIMARY KEY (view, sport)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sports_day ON sports(day);
CREATE INDEX IF NOT EXISTS views_visit ON views(visit);
