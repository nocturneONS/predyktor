-- Lista oczekujących (26.12.2026), D1 predyktor-waitlist. Adresy e-mail: tylko tu, dostęp ma wyłącznie admin.
CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, lang TEXT NOT NULL, created INTEGER NOT NULL, sends INTEGER NOT NULL DEFAULT 0, sent INTEGER, confirmed INTEGER);
CREATE INDEX IF NOT EXISTS people_queue ON people(confirmed, sends, created);
-- Próby z jednego połączenia danego dnia: skrót zamiast adresu IP, kasowane następnego dnia. Wiersz „mail” to licznik wysłanych wiadomości.
CREATE TABLE IF NOT EXISTS tries (day TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, who));
