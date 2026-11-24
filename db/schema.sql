CREATE TABLE IF NOT EXISTS prediction_runs (
    id BIGSERIAL PRIMARY KEY,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','partial','failed')),
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    error TEXT
);

CREATE TABLE IF NOT EXISTS predictions (
    id BIGSERIAL PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_match_id TEXT NOT NULL,
    tour TEXT NOT NULL CHECK (tour IN ('ATP','WTA','CHALLENGER')),
    competition_level TEXT NOT NULL,
    league TEXT,
    tourney_name TEXT,
    kickoff_utc TIMESTAMPTZ NOT NULL,
    player_a TEXT NOT NULL,
    player_b TEXT NOT NULL,
    player_a_id TEXT,
    player_b_id TEXT,
    surface TEXT,
    round TEXT,
    best_of SMALLINT NOT NULL DEFAULT 3,
    odds_a NUMERIC(10,4) NOT NULL,
    odds_b NUMERIC(10,4) NOT NULL,
    model_probability_a DOUBLE PRECISION NOT NULL,
    model_probability_b DOUBLE PRECISION NOT NULL,
    market_probability_a DOUBLE PRECISION NOT NULL,
    market_probability_b DOUBLE PRECISION NOT NULL,
    edge_a DOUBLE PRECISION NOT NULL,
    edge_b DOUBLE PRECISION NOT NULL,
    model_favorite_side TEXT NOT NULL,
    market_favorite_side TEXT NOT NULL,
    market_analysis JSONB NOT NULL DEFAULT '{}'::jsonb,
    features JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','settled','void','unresolved')),
    match_date DATE,
    winner_name TEXT,
    winner_side TEXT,
    score_raw TEXT,
    set_score_a SMALLINT,
    set_score_b SMALLINT,
    result_type TEXT,
    model_correct BOOLEAN,
    market_correct BOOLEAN,
    model_market_relation TEXT,
    settlement_attempts INTEGER NOT NULL DEFAULT 0,
    settlement_reason TEXT,
    last_checked_at TIMESTAMPTZ,
    settled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(provider, provider_match_id)
);
CREATE INDEX IF NOT EXISTS predictions_status_kickoff_idx ON predictions(status,kickoff_utc);
CREATE INDEX IF NOT EXISTS predictions_tour_status_idx ON predictions(tour,status);
CREATE TABLE IF NOT EXISTS settlement_checks (
    id BIGSERIAL PRIMARY KEY,
    prediction_id BIGINT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason TEXT NOT NULL,
    candidate_count INTEGER NOT NULL DEFAULT 0,
    candidate_summary JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS settlement_checks_prediction_idx ON settlement_checks(prediction_id,checked_at DESC);
