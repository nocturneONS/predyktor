-- OwlTips: Market-First Pick Selection Engine (specyfikacja właściciela 20.12.2026).
-- Addytywna: nowe tabele w app_private, bez zmian w istniejących danych.
-- - pick_engine_config: progi i parametry (edytowane z panelu admina, bez zmian w kodzie);
-- - pick_engine_runs: każde uruchomienie (po partii kursów), z kopią użytej konfiguracji;
-- - pick_engine_decisions: pełny ślad decyzji dla każdego meczu w każdym uruchomieniu;
-- - pick_proposals: kolejka propozycji VALUE CONFIRMED / PREMIUM do zatwierdzenia przez admina.
-- Dostęp ma tylko rola panelu admina (predyktor_admin_api); rola User API nie ma tu żadnych praw.

BEGIN;

CREATE TABLE IF NOT EXISTS app_private.pick_engine_config (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  updated_by uuid REFERENCES app_private.user_profiles(auth_user_id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_private.pick_engine_config (id, config) VALUES (1, '{"version":1,"mode":"shadow"}') ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_private.pick_engine_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('batch','manual')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  config jsonb NOT NULL,
  catalogue_published_at timestamptz,
  events_evaluated integer NOT NULL DEFAULT 0,
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text
);
CREATE INDEX IF NOT EXISTS pick_engine_runs_started_idx ON app_private.pick_engine_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS app_private.pick_engine_decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES app_private.pick_engine_runs(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.tennis_events(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('NO_BET','OBSERVATION','MARKET_AGREEMENT','MARKET_DISAGREEMENT','VALUE_CONFIRMED','PREMIUM')),
  selection_key text CHECK (selection_key IN ('player_a','player_b')),
  prediction_ref text,
  segment text,
  ev numeric,
  ev_low numeric,
  deviation_pp numeric,
  best_odds numeric,
  best_provider text,
  decision jsonb NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pick_engine_decisions_event_idx ON app_private.pick_engine_decisions (event_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS pick_engine_decisions_run_idx ON app_private.pick_engine_decisions (run_id);

CREATE TABLE IF NOT EXISTS app_private.pick_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.tennis_events(id) ON DELETE CASCADE,
  market_key text NOT NULL,
  selection_key text NOT NULL CHECK (selection_key IN ('player_a','player_b')),
  category text NOT NULL CHECK (category IN ('VALUE_CONFIRMED','PREMIUM')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  first_decision_id bigint REFERENCES app_private.pick_engine_decisions(id) ON DELETE SET NULL,
  latest_decision_id bigint REFERENCES app_private.pick_engine_decisions(id) ON DELETE SET NULL,
  latest_decision jsonb NOT NULL,
  min_odds_profitable numeric,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expired_reason text,
  reviewed_by uuid REFERENCES app_private.user_profiles(auth_user_id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text,
  tip_id uuid REFERENCES public.published_tips(id) ON DELETE SET NULL,
  UNIQUE (event_id, market_key, selection_key)
);
CREATE INDEX IF NOT EXISTS pick_proposals_status_idx ON app_private.pick_proposals (status, last_seen_at DESC);

GRANT SELECT, UPDATE (config, updated_by, updated_at) ON app_private.pick_engine_config TO predyktor_admin_api;
GRANT SELECT, INSERT, UPDATE (finished_at, events_evaluated, counts, error) ON app_private.pick_engine_runs TO predyktor_admin_api;
GRANT SELECT, INSERT ON app_private.pick_engine_decisions TO predyktor_admin_api;
GRANT SELECT, INSERT, UPDATE (category, status, latest_decision_id, latest_decision, min_odds_profitable, last_seen_at,
  expired_reason, reviewed_by, reviewed_at, review_note, tip_id) ON app_private.pick_proposals TO predyktor_admin_api;

COMMIT;
