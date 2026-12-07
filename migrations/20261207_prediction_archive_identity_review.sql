-- Prediction-time archive identity review queue. Does not mutate source CSV archives.
CREATE TABLE IF NOT EXISTS prediction_archive_identity_reviews (
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL REFERENCES tennis_events(id) ON DELETE CASCADE,
  player_id UUID NOT NULL REFERENCES tennis_players(id) ON DELETE CASCADE,
  tour TEXT NOT NULL CHECK (tour IN ('ATP','WTA','CHALLENGER')),
  observed_name TEXT NOT NULL,
  candidate_archive_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_context JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','deferred')),
  selected_archive_player_id TEXT,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, player_id)
);
CREATE INDEX IF NOT EXISTS prediction_archive_identity_reviews_status_idx
  ON prediction_archive_identity_reviews(status, created_at DESC);
CREATE INDEX IF NOT EXISTS prediction_archive_identity_reviews_player_idx
  ON prediction_archive_identity_reviews(player_id, status);