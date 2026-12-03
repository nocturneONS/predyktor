-- PREDYKTOR: provider-independent tennis player identity registry.
-- Idempotent migration. A player has no tour/gender field: tour level belongs to
-- an event/competition, not to the person's identity.

CREATE TABLE IF NOT EXISTS tennis_players (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    country_code CHAR(3),
    birth_date DATE,
    handedness TEXT CHECK (handedness IN ('R','L','A') OR handedness IS NULL),
    height_cm SMALLINT CHECK (height_cm > 0 OR height_cm IS NULL),
    profile_url TEXT,
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tennis_players_normalized_name_idx
    ON tennis_players(normalized_name);

CREATE TABLE IF NOT EXISTS tennis_player_provider_ids (
    id BIGSERIAL PRIMARY KEY,
    player_id UUID NOT NULL REFERENCES tennis_players(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_player_id TEXT NOT NULL,
    provider_name TEXT,
    provider_slug TEXT,
    source_url TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(provider, provider_player_id)
);
CREATE INDEX IF NOT EXISTS tennis_player_provider_ids_player_idx
    ON tennis_player_provider_ids(player_id);
CREATE INDEX IF NOT EXISTS tennis_player_provider_ids_slug_idx
    ON tennis_player_provider_ids(provider, provider_slug)
    WHERE provider_slug IS NOT NULL;

CREATE TABLE IF NOT EXISTS tennis_player_aliases (
    id BIGSERIAL PRIMARY KEY,
    player_id UUID NOT NULL REFERENCES tennis_players(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    normalized_alias TEXT NOT NULL,
    provider TEXT,
    alias_type TEXT NOT NULL DEFAULT 'display_name',
    confidence NUMERIC(4,3) NOT NULL DEFAULT 1.000
        CHECK (confidence >= 0 AND confidence <= 1),
    status TEXT NOT NULL DEFAULT 'confirmed'
        CHECK (status IN ('pending','confirmed','rejected')),
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(player_id, provider, normalized_alias, alias_type)
);
CREATE INDEX IF NOT EXISTS tennis_player_aliases_normalized_idx
    ON tennis_player_aliases(normalized_alias, status);
CREATE INDEX IF NOT EXISTS tennis_player_aliases_player_idx
    ON tennis_player_aliases(player_id);

CREATE TABLE IF NOT EXISTS tennis_player_identity_review (
    id BIGSERIAL PRIMARY KEY,
    observed_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_player_id TEXT,
    candidate_player_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_context JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','resolved','rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tennis_player_identity_review_status_idx
    ON tennis_player_identity_review(status, created_at DESC);
