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


-- Canonical events and provider-specific event/market identifiers.
CREATE TABLE IF NOT EXISTS tennis_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    player_a_id UUID NOT NULL REFERENCES tennis_players(id),
    player_b_id UUID NOT NULL REFERENCES tennis_players(id),
    scheduled_at TIMESTAMPTZ,
    tournament_name TEXT,
    competition_label TEXT,
    surface TEXT,
    round_name TEXT,
    status TEXT NOT NULL DEFAULT 'scheduled',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (player_a_id <> player_b_id)
);
CREATE INDEX IF NOT EXISTS tennis_events_players_time_idx
    ON tennis_events(player_a_id, player_b_id, scheduled_at);

CREATE TABLE IF NOT EXISTS tennis_event_provider_ids (
    id BIGSERIAL PRIMARY KEY,
    event_id UUID NOT NULL REFERENCES tennis_events(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_event_id TEXT NOT NULL,
    provider_category_id TEXT,
    provider_tournament_id TEXT,
    provider_slug TEXT,
    source_url TEXT,
    mapping_method TEXT NOT NULL DEFAULT 'provider_fixture',
    confidence NUMERIC(4,3) NOT NULL DEFAULT 1.000
        CHECK (confidence >= 0 AND confidence <= 1),
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(provider, provider_event_id)
);
CREATE INDEX IF NOT EXISTS tennis_event_provider_ids_event_idx
    ON tennis_event_provider_ids(event_id);

CREATE TABLE IF NOT EXISTS tennis_event_markets (
    id BIGSERIAL PRIMARY KEY,
    event_provider_id BIGINT NOT NULL REFERENCES tennis_event_provider_ids(id) ON DELETE CASCADE,
    provider_market_id TEXT NOT NULL,
    market_type_id TEXT,
    market_name TEXT,
    market_type_name TEXT,
    market_kind TEXT,
    specifiers JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(event_provider_id, provider_market_id)
);
CREATE INDEX IF NOT EXISTS tennis_event_markets_provider_idx
    ON tennis_event_markets(event_provider_id, market_type_id);

CREATE TABLE IF NOT EXISTS tennis_event_outcomes (
    id BIGSERIAL PRIMARY KEY,
    market_id BIGINT NOT NULL REFERENCES tennis_event_markets(id) ON DELETE CASCADE,
    provider_outcome_id TEXT NOT NULL,
    outcome_name TEXT NOT NULL,
    odds NUMERIC(12,4),
    previous_odds NUMERIC(12,4),
    display_status TEXT,
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(market_id, provider_outcome_id)
);
CREATE INDEX IF NOT EXISTS tennis_event_outcomes_market_idx
    ON tennis_event_outcomes(market_id);

CREATE TABLE IF NOT EXISTS tennis_event_odds_history (
    id BIGSERIAL PRIMARY KEY,
    outcome_id BIGINT NOT NULL REFERENCES tennis_event_outcomes(id) ON DELETE CASCADE,
    odds NUMERIC(12,4) NOT NULL CHECK (odds > 1),
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tennis_event_odds_history_outcome_idx
    ON tennis_event_odds_history(outcome_id, observed_at DESC);
