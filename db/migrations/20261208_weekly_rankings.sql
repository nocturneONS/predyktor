-- Weekly ATP/WTA ranking sync. Existing player identities are never created here.
ALTER TABLE tennis_players
    ADD COLUMN IF NOT EXISTS active_ranking INTEGER,
    ADD COLUMN IF NOT EXISTS previous_ranking INTEGER,
    ADD COLUMN IF NOT EXISTS ranking_tour TEXT;

DO $ranking$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='tennis_players_active_ranking_positive') THEN
        ALTER TABLE tennis_players ADD CONSTRAINT tennis_players_active_ranking_positive
          CHECK (active_ranking IS NULL OR active_ranking > 0) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='tennis_players_previous_ranking_positive') THEN
        ALTER TABLE tennis_players ADD CONSTRAINT tennis_players_previous_ranking_positive
          CHECK (previous_ranking IS NULL OR previous_ranking > 0) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='tennis_players_ranking_tour_valid') THEN
        ALTER TABLE tennis_players ADD CONSTRAINT tennis_players_ranking_tour_valid
          CHECK (ranking_tour IS NULL OR ranking_tour IN ('ATP','WTA')) NOT VALID;
    END IF;
END $ranking$;

CREATE INDEX IF NOT EXISTS tennis_players_active_ranking_idx
    ON tennis_players(ranking_tour, active_ranking)
    WHERE active_ranking IS NOT NULL;

CREATE TABLE IF NOT EXISTS tennis_ranking_identity_review (
    id BIGSERIAL PRIMARY KEY,
    tour TEXT NOT NULL CHECK (tour IN ('ATP','WTA')),
    ranking_date DATE NOT NULL,
    ranking_position INTEGER NOT NULL CHECK (ranking_position > 0),
    observed_name TEXT NOT NULL,
    country_code CHAR(3),
    points INTEGER,
    candidate_player_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    raw_entry JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','resolved','rejected')),
    resolved_player_id UUID REFERENCES tennis_players(id),
    resolved_by UUID,
    resolution_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(tour, ranking_date, ranking_position)
);
CREATE INDEX IF NOT EXISTS tennis_ranking_identity_review_status_idx
    ON tennis_ranking_identity_review(status, tour, ranking_date DESC, ranking_position);

CREATE TABLE IF NOT EXISTS tennis_ranking_sync_runs (
    id BIGSERIAL PRIMARY KEY,
    tour TEXT NOT NULL CHECK (tour IN ('ATP','WTA')),
    ranking_date DATE NOT NULL,
    parsed_count INTEGER NOT NULL DEFAULT 0,
    matched_count INTEGER NOT NULL DEFAULT 0,
    ambiguous_count INTEGER NOT NULL DEFAULT 0,
    unmatched_count INTEGER NOT NULL DEFAULT 0,
    source_url TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(tour, ranking_date)
);
