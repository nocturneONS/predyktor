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
    betfan_event_id BIGINT,
    betfan_odds JSONB NOT NULL DEFAULT '{}'::jsonb,
    betfan_updated_at TIMESTAMPTZ,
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


-- BETFAN event and market mapping. MoviOdds remains the prediction/results provider.
CREATE TABLE IF NOT EXISTS betfan_events (
    prediction_id BIGINT PRIMARY KEY REFERENCES predictions(id) ON DELETE CASCADE,
    event_id BIGINT NOT NULL,
    category_id INTEGER NOT NULL,
    event_name TEXT,
    event_start TIMESTAMPTZ,
    matched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS betfan_events_event_idx ON betfan_events(event_id);

CREATE TABLE IF NOT EXISTS betfan_market_outcomes (
    prediction_id BIGINT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
    strategy TEXT NOT NULL CHECK (strategy IN ('hades','zeus','hera','winner_a','winner_b')),
    market_key TEXT NOT NULL,
    event_id BIGINT NOT NULL,
    game_id BIGINT NOT NULL,
    outcome_id BIGINT NOT NULL,
    selection_key TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(prediction_id,strategy)
);
CREATE INDEX IF NOT EXISTS betfan_market_outcomes_outcome_idx
    ON betfan_market_outcomes(outcome_id);

CREATE TABLE IF NOT EXISTS betfan_odds_current (
    prediction_id BIGINT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
    strategy TEXT NOT NULL CHECK (strategy IN ('hades','zeus','hera','winner_a','winner_b')),
    event_id BIGINT NOT NULL,
    game_id BIGINT NOT NULL,
    outcome_id BIGINT NOT NULL,
    odds NUMERIC(12,4) NOT NULL CHECK (odds > 1),
    observed_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(prediction_id,strategy)
);

CREATE TABLE IF NOT EXISTS betfan_odds_history (
    id BIGSERIAL PRIMARY KEY,
    prediction_id BIGINT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
    strategy TEXT NOT NULL CHECK (strategy IN ('hades','zeus','hera','winner_a','winner_b')),
    event_id BIGINT NOT NULL,
    game_id BIGINT NOT NULL,
    outcome_id BIGINT NOT NULL,
    odds NUMERIC(12,4) NOT NULL CHECK (odds > 1),
    observed_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS betfan_odds_history_prediction_idx
    ON betfan_odds_history(prediction_id,strategy,observed_at DESC);


-- Full BETFAN daily tennis catalogue, independent of PREDYKTOR predictions.
CREATE TABLE IF NOT EXISTS betfan_catalog_events (
 event_id BIGINT PRIMARY KEY, category_id INTEGER NOT NULL, event_name TEXT,
 event_start TIMESTAMPTZ, event_date DATE NOT NULL, participants JSONB NOT NULL DEFAULT '[]'::jsonb,
 team1 TEXT, team2 TEXT, tournament_name TEXT, country TEXT, location TEXT,
 raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb, first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS betfan_catalog_events_date_idx ON betfan_catalog_events(event_date,category_id);
ALTER TABLE betfan_catalog_events ADD COLUMN IF NOT EXISTS team1 TEXT;
ALTER TABLE betfan_catalog_events ADD COLUMN IF NOT EXISTS team2 TEXT;
ALTER TABLE betfan_catalog_events ADD COLUMN IF NOT EXISTS tournament_name TEXT;
ALTER TABLE betfan_catalog_events ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE betfan_catalog_events ADD COLUMN IF NOT EXISTS location TEXT;
CREATE TABLE IF NOT EXISTS betfan_catalog_markets (
 game_id BIGINT PRIMARY KEY, event_id BIGINT NOT NULL REFERENCES betfan_catalog_events(event_id) ON DELETE CASCADE,
 game_name TEXT, game_type TEXT, argument TEXT, market_status TEXT,
 raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS betfan_catalog_markets_event_idx ON betfan_catalog_markets(event_id,game_type);
CREATE TABLE IF NOT EXISTS betfan_catalog_outcomes (
 outcome_id BIGINT PRIMARY KEY, event_id BIGINT NOT NULL REFERENCES betfan_catalog_events(event_id) ON DELETE CASCADE,
 game_id BIGINT NOT NULL REFERENCES betfan_catalog_markets(game_id) ON DELETE CASCADE,
 outcome_name TEXT NOT NULL, outcome_status TEXT, odds NUMERIC(12,4),
 raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS betfan_catalog_outcomes_event_idx ON betfan_catalog_outcomes(event_id,game_id);
CREATE TABLE IF NOT EXISTS betfan_catalog_odds_current (
 outcome_id BIGINT PRIMARY KEY REFERENCES betfan_catalog_outcomes(outcome_id) ON DELETE CASCADE,
 event_id BIGINT NOT NULL REFERENCES betfan_catalog_events(event_id) ON DELETE CASCADE,
 game_id BIGINT NOT NULL REFERENCES betfan_catalog_markets(game_id) ON DELETE CASCADE,
 odds NUMERIC(12,4) NOT NULL CHECK (odds > 1), observed_at TIMESTAMPTZ NOT NULL,last_seen_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS betfan_catalog_odds_event_idx ON betfan_catalog_odds_current(event_id,game_id);
CREATE TABLE IF NOT EXISTS betfan_catalog_odds_history (
 id BIGSERIAL PRIMARY KEY, outcome_id BIGINT NOT NULL,event_id BIGINT NOT NULL,game_id BIGINT NOT NULL,
 odds NUMERIC(12,4) NOT NULL CHECK (odds > 1),observed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS betfan_catalog_odds_history_outcome_idx ON betfan_catalog_odds_history(outcome_id,observed_at DESC);

CREATE TABLE IF NOT EXISTS betfan_player_aliases (
    alias_norm TEXT PRIMARY KEY,
    alias_display TEXT NOT NULL,
    player_id TEXT NOT NULL,
    canonical_name TEXT NOT NULL,
    source TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('confirmed','rejected')) DEFAULT 'confirmed',
    confidence NUMERIC(4,3) NOT NULL DEFAULT 1.0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS betfan_player_aliases_player_idx
    ON betfan_player_aliases(player_id);

CREATE TABLE IF NOT EXISTS betfan_alias_review (
    id BIGSERIAL PRIMARY KEY,
    alias_display TEXT NOT NULL,
    alias_norm TEXT NOT NULL,
    candidate_player_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_context JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL CHECK (status IN ('pending','confirmed','rejected')) DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(alias_norm,source_context)
);

-- Idempotent additions for databases created before the BETFAN integration.
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS betfan_event_id BIGINT;
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS betfan_odds JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS betfan_updated_at TIMESTAMPTZ;
-- Central provider-independent tennis player identity registry.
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
    approved_market_kind TEXT,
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
    approved_selection BOOLEAN NOT NULL DEFAULT FALSE,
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

-- Keep only one opening snapshot per outcome; current prices stay in the main tables.
CREATE UNIQUE INDEX IF NOT EXISTS tennis_event_odds_history_one_opening_idx
    ON tennis_event_odds_history(outcome_id);
CREATE UNIQUE INDEX IF NOT EXISTS betfan_catalog_odds_history_one_opening_idx
    ON betfan_catalog_odds_history(outcome_id);

-- Ignore subsequent history inserts: current prices are stored in the main tables.
CREATE OR REPLACE FUNCTION public.keep_first_odds_history_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    already_recorded boolean;
BEGIN
    PERFORM pg_advisory_xact_lock(
        hashtextextended(TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME || ':' || NEW.outcome_id::text, 0)
    );
    EXECUTE format(
        'SELECT EXISTS (SELECT 1 FROM %I.%I WHERE outcome_id = $1)',
        TG_TABLE_SCHEMA, TG_TABLE_NAME
    ) INTO already_recorded USING NEW.outcome_id;
    IF already_recorded THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tennis_event_odds_history_keep_first ON tennis_event_odds_history;
CREATE TRIGGER tennis_event_odds_history_keep_first
    BEFORE INSERT ON tennis_event_odds_history
    FOR EACH ROW EXECUTE FUNCTION public.keep_first_odds_history_snapshot();

DROP TRIGGER IF EXISTS betfan_catalog_odds_history_keep_first ON betfan_catalog_odds_history;
CREATE TRIGGER betfan_catalog_odds_history_keep_first
    BEFORE INSERT ON betfan_catalog_odds_history
    FOR EACH ROW EXECUTE FUNCTION public.keep_first_odds_history_snapshot();

-- Persistent idempotency guard: survives cleanup of expired prediction rows.
CREATE TABLE IF NOT EXISTS prediction_event_locks (
    canonical_event_id UUID PRIMARY KEY,
    prediction_id BIGINT,
    odds_bookmaker TEXT NOT NULL,
    first_odds_market_id BIGINT,
    outcome_id_a BIGINT,
    outcome_id_b BIGINT,
    first_odds_a NUMERIC(12,4) NOT NULL,
    first_odds_b NUMERIC(12,4) NOT NULL,
    first_odds_observed_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS prediction_event_locks_prediction_idx
    ON prediction_event_locks(prediction_id);

ALTER TABLE tennis_event_markets
    ADD COLUMN IF NOT EXISTS approved_market_kind TEXT;
ALTER TABLE tennis_event_outcomes
    ADD COLUMN IF NOT EXISTS approved_selection BOOLEAN NOT NULL DEFAULT FALSE;

-- Safe deployment marker: first-odds schema migration; legacy strategy tables are preserved.


-- Durable canonical player merges. Keep merged rows as tombstones so old
-- external references can be diagnosed and resolved instead of silently lost.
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


-- Continuous exact-full-name reconciliation. Called by every shared resolver
-- when multiple active profiles have the same complete token multiset.
-- Exact token equality is the rule; all structural and identity conflicts fail closed.
CREATE OR REPLACE FUNCTION public.merge_exact_name_player_duplicates(p_player_ids uuid[])
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
    v_ids uuid[];
    v_survivor uuid;
    v_duplicate uuid;
    v_signature text;
    v_current_signature text;
    v_player record;
    v_fk record;
    v_survivor_name text;
    v_duplicate_name text;
    v_updates jsonb;
    v_rows integer;
    v_conflicts integer;
    v_approval jsonb;
BEGIN
    IF p_player_ids IS NULL OR cardinality(p_player_ids) < 2 THEN
        RAISE EXCEPTION 'At least two player IDs are required for exact-name reconciliation';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext('exact-full-name-player-merge'),
        hashtext(array_to_string(ARRAY(SELECT id::text FROM unnest(p_player_ids) id ORDER BY id::text), '|'))
    );

    SELECT array_agg(p.id ORDER BY p.created_at, p.id)
      INTO v_ids
      FROM tennis_players p
     WHERE p.id = ANY(p_player_ids)
       AND p.merged_into_player_id IS NULL;

    IF cardinality(v_ids) <> (SELECT count(DISTINCT id) FROM unnest(p_player_ids) id) THEN
        RAISE EXCEPTION 'One or more candidate profiles are missing or already merged';
    END IF;

    PERFORM 1 FROM tennis_players
     WHERE id = ANY(v_ids)
     ORDER BY id
     FOR UPDATE;

    v_signature := NULL;
    FOR v_player IN
        SELECT id, normalized_name
          FROM tennis_players
         WHERE id = ANY(v_ids)
         ORDER BY id
    LOOP
        IF v_player.normalized_name IS NULL
           OR array_length(string_to_array(trim(v_player.normalized_name), ' '), 1) < 2
           OR EXISTS (
               SELECT 1
                 FROM unnest(string_to_array(trim(v_player.normalized_name), ' ')) AS token(value)
                WHERE length(token.value) < 2
           ) THEN
            RAISE EXCEPTION 'Initials or incomplete names cannot be automatically merged';
        END IF;

        SELECT array_to_string(
                   ARRAY(SELECT value
                           FROM unnest(string_to_array(trim(v_player.normalized_name), ' ')) AS token(value)
                          ORDER BY value),
                   ' '
               )
          INTO v_current_signature;

        IF v_signature IS NULL THEN
            v_signature := v_current_signature;
        ELSIF v_signature <> v_current_signature THEN
            RAISE EXCEPTION 'Candidate profiles do not share the exact complete token signature';
        END IF;
    END LOOP;

    -- Require an actual order variation, not merely two records with the
    -- same spelling. This targets the known first-name/last-name inversion
    -- while leaving same-spelling homonyms in manual review.
    SELECT count(DISTINCT normalized_name) INTO v_conflicts
      FROM tennis_players
     WHERE id = ANY(v_ids);
    IF v_conflicts < 2 THEN
        RAISE EXCEPTION 'Exact-name duplicates have no name-order variation; manual identity review is required';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM (
          SELECT count(DISTINCT birth_date) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND birth_date IS NOT NULL
          UNION ALL
          SELECT count(DISTINCT upper(country_code)) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND country_code IS NOT NULL
          UNION ALL
          SELECT count(DISTINCT upper(handedness)) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND handedness IS NOT NULL
          UNION ALL
          SELECT count(DISTINCT height_cm) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND height_cm IS NOT NULL
      ) facts
     WHERE facts.n > 1;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Conflicting verified biographical attributes prevent automatic merge';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM (
          SELECT provider, provider_player_id
            FROM tennis_player_provider_ids
           WHERE player_id = ANY(v_ids)
           GROUP BY provider, provider_player_id
          HAVING count(DISTINCT player_id) > 1
      ) collisions;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Provider identity collision prevents automatic merge';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM tennis_events
     WHERE player_a_id = ANY(v_ids)
       AND player_b_id = ANY(v_ids)
       AND player_a_id <> player_b_id;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Merge would turn an existing event into a player-vs-self event';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM pg_constraint con
      JOIN pg_class target ON target.oid = con.confrelid
      JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
      JOIN pg_attribute target_att
        ON target_att.attrelid = target.oid AND target_att.attnum = con.confkey[1]
     WHERE con.contype = 'f'
       AND target_ns.nspname = 'public'
       AND target.relname = 'tennis_players'
       AND target_att.attname = 'id'
       AND array_length(con.conkey, 1) <> 1;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Unsupported composite foreign keys prevent automatic merge';
    END IF;

    -- Prefer a profile already linked to the namespaced archive ID; otherwise
    -- retain the oldest profile. This preserves the established archive UUID.
    SELECT p.id, p.display_name
      INTO v_survivor, v_survivor_name
      FROM tennis_players p
     WHERE p.id = ANY(v_ids)
     ORDER BY
       CASE WHEN EXISTS (
           SELECT 1 FROM tennis_player_provider_ids pi
            WHERE pi.player_id = p.id
              AND pi.provider LIKE 'predyktor_archive:%'
       ) THEN 0 ELSE 1 END,
       p.created_at,
       p.id
     LIMIT 1;

    FOR v_player IN
        SELECT p.id, p.display_name
          FROM tennis_players p
         WHERE p.id = ANY(v_ids) AND p.id <> v_survivor
         ORDER BY p.created_at, p.id
    LOOP
        v_duplicate := v_player.id;
        v_duplicate_name := v_player.display_name;
        v_updates := '{}'::jsonb;

        DELETE FROM tennis_player_aliases d
         USING tennis_player_aliases s
         WHERE d.player_id = v_duplicate
           AND s.player_id = v_survivor
           AND d.provider IS NOT DISTINCT FROM s.provider
           AND d.normalized_alias = s.normalized_alias
           AND d.alias_type = s.alias_type;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_updates := v_updates || jsonb_build_object('public.tennis_player_aliases.deduplicated', v_rows);

        FOR v_fk IN
            SELECT ns.nspname AS table_schema, rel.relname AS table_name,
                   att.attname AS column_name
              FROM pg_constraint con
              JOIN pg_class rel ON rel.oid = con.conrelid
              JOIN pg_namespace ns ON ns.oid = rel.relnamespace
              JOIN pg_attribute att
                ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
              JOIN pg_class target ON target.oid = con.confrelid
              JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
              JOIN pg_attribute target_att
                ON target_att.attrelid = target.oid AND target_att.attnum = con.confkey[1]
             WHERE con.contype = 'f'
               AND target_ns.nspname = 'public'
               AND target.relname = 'tennis_players'
               AND target_att.attname = 'id'
               AND array_length(con.conkey, 1) = 1
             ORDER BY ns.nspname, rel.relname, att.attname
        LOOP
            IF v_fk.table_schema = 'public'
               AND v_fk.table_name = 'tennis_players'
               AND v_fk.column_name = 'merged_into_player_id' THEN
                CONTINUE;
            END IF;

            EXECUTE format(
                'UPDATE %I.%I SET %I = $1 WHERE %I = $2',
                v_fk.table_schema, v_fk.table_name,
                v_fk.column_name, v_fk.column_name
            ) USING v_survivor, v_duplicate;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_updates := v_updates || jsonb_build_object(
                v_fk.table_schema || '.' || v_fk.table_name || '.' || v_fk.column_name,
                v_rows
            );
        END LOOP;

        UPDATE tennis_player_identity_review r
           SET candidate_player_ids = (
               SELECT COALESCE(
                   jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),
                   '[]'::jsonb
               )
                 FROM (
                     SELECT DISTINCT
                            CASE WHEN value = v_duplicate::text
                                 THEN v_survivor::text ELSE value END AS candidate_id
                       FROM jsonb_array_elements_text(r.candidate_player_ids)
                 ) candidates
           ),
               updated_at = now()
         WHERE r.candidate_player_ids ? v_duplicate::text;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_updates := v_updates || jsonb_build_object(
            'public.tennis_player_identity_review.candidate_player_ids', v_rows
        );

        v_approval := jsonb_build_object(
            'reviewer', 'system:exact_full_name_token_set_v1',
            'reason', 'Automatic canonical merge under the user-approved exact full-name token-set rule',
            'automatic_rule', 'exact_full_name_token_set_v1',
            'evidence', jsonb_build_array(jsonb_build_object(
                'kind', 'exact_full_name_token_set',
                'reference', v_signature
            ))
        );

        INSERT INTO tennis_player_identity_merges
            (survivor_player_id, merged_player_id, survivor_name, merged_name,
             name_token_signature, approval, reference_updates)
        VALUES
            (v_survivor, v_duplicate, v_survivor_name, v_duplicate_name,
             v_signature, v_approval, v_updates);

        UPDATE tennis_players survivor
           SET birth_date = COALESCE(survivor.birth_date, duplicate.birth_date),
               country_code = COALESCE(survivor.country_code, duplicate.country_code),
               handedness = COALESCE(survivor.handedness, duplicate.handedness),
               height_cm = COALESCE(survivor.height_cm, duplicate.height_cm),
               profile_url = COALESCE(survivor.profile_url, duplicate.profile_url),
               is_verified = survivor.is_verified OR duplicate.is_verified,
               updated_at = now()
          FROM tennis_players duplicate
         WHERE survivor.id = v_survivor
           AND duplicate.id = v_duplicate;

        UPDATE tennis_players
           SET merged_into_player_id = v_survivor,
               metadata = metadata || jsonb_build_object(
                   'merged_into_player_id', v_survivor::text,
                   'identity_merge_rule', 'exact_full_name_token_set_v1'
               ),
               updated_at = now()
         WHERE id = v_duplicate
           AND merged_into_player_id IS NULL;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Failed to tombstone duplicate player profile %', v_duplicate;
        END IF;
    END LOOP;

    RETURN v_survivor;
END;
$$;
