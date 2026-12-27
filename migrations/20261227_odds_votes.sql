-- Kciuki w Market Edge, Value Bets i Dropping odds (właściciel, 27.12.2026, 17:58).
-- Osobno od kciuków przy typach: nie wchodzą do rankingu głosujących. snapshot (zakład i kurs z chwili głosu) zostaje na wypadek, gdyby właściciel kazał je rozliczać.
-- Zapisuje tylko User API, po sprawdzeniu, że pozycja jest na liście i mecz się nie zaczął.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.odds_votes (
  item text NOT NULL CHECK (length(item) BETWEEN 6 AND 300),
  auth_user_id uuid NOT NULL REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  section text NOT NULL CHECK (section IN ('edge', 'late', 'drop')),
  vote text NOT NULL CHECK (vote IN ('up', 'down')),
  event_start timestamptz NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item, auth_user_id)
);
CREATE INDEX IF NOT EXISTS odds_votes_event_start ON app_private.odds_votes (event_start);
CREATE INDEX IF NOT EXISTS odds_votes_user ON app_private.odds_votes (auth_user_id);
REVOKE ALL ON app_private.odds_votes FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON app_private.odds_votes TO predyktor_user_api;
GRANT UPDATE (vote, updated_at) ON app_private.odds_votes TO predyktor_user_api;
COMMIT;
