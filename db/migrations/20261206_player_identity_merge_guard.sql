-- Durable canonical player merges and prevention of duplicate identities.
-- Merge tombstones are retained for auditability; application lookups must use
-- merged_into_player_id IS NULL.

ALTER TABLE tennis_players
    ADD COLUMN IF NOT EXISTS merged_into_player_id UUID
        REFERENCES tennis_players(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS tennis_players_active_name_idx
    ON tennis_players(normalized_name)
    WHERE merged_into_player_id IS NULL;

CREATE INDEX IF NOT EXISTS tennis_players_merged_into_idx
    ON tennis_players(merged_into_player_id)
    WHERE merged_into_player_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS tennis_player_identity_merges (
    id BIGSERIAL PRIMARY KEY,
    survivor_player_id UUID NOT NULL,
    merged_player_id UUID NOT NULL,
    survivor_name TEXT NOT NULL,
    merged_name TEXT NOT NULL,
    name_token_signature TEXT NOT NULL,
    approval JSONB NOT NULL,
    reference_updates JSONB NOT NULL DEFAULT '{}'::jsonb,
    merged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (survivor_player_id <> merged_player_id),
    UNIQUE (merged_player_id)
);

CREATE INDEX IF NOT EXISTS tennis_player_identity_merges_survivor_idx
    ON tennis_player_identity_merges(survivor_player_id, merged_at DESC);
