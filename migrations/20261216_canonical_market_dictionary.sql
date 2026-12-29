-- Canonical bookmaker market dictionary.
-- Additive only: preserves all existing provider IDs, source payloads and odds history.
-- No aliases are auto-approved and no historical rows are backfilled by this migration.

BEGIN;

CREATE TABLE IF NOT EXISTS public.canonical_settlement_profiles (
  settlement_profile_id text PRIMARY KEY,
  canonical_name text NOT NULL,
  description text NULL,
  settlement_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved','deprecated')),
  definition_version integer NOT NULL DEFAULT 1 CHECK (definition_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.canonical_markets (
  canonical_market_id text PRIMARY KEY,
  sport text NOT NULL,
  discipline text NOT NULL,
  market_family text NOT NULL,
  market_scope text NOT NULL
    CHECK (market_scope IN ('match','set','game','player','other')),
  period_type text NOT NULL DEFAULT 'match'
    CHECK (period_type IN ('match','set','game','none')),
  period_number smallint NULL,
  settlement_profile_id text NOT NULL
    REFERENCES public.canonical_settlement_profiles(settlement_profile_id),
  canonical_name text NOT NULL,
  contract_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  definition_version integer NOT NULL DEFAULT 1 CHECK (definition_version > 0),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved','deprecated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS canonical_markets_family_scope_idx
  ON public.canonical_markets (sport, discipline, market_family, market_scope, period_type, period_number);

-- Prevent two IDs from representing the same contract identity.
CREATE UNIQUE INDEX IF NOT EXISTS canonical_markets_identity_uq
  ON public.canonical_markets
    (sport, discipline, market_family, market_scope, period_type,
     COALESCE(period_number, 0), settlement_profile_id, contract_parameters);

CREATE TABLE IF NOT EXISTS public.provider_market_aliases (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  source_market_type_id text NULL,
  source_market_code text NULL,
  source_market_name text NOT NULL,
  source_market_name_normalized text NOT NULL,
  source_market_kind text NULL,
  -- Contract-defining source attributes only. Do not put the line or selection here.
  source_specifier_signature jsonb NOT NULL DEFAULT '{}'::jsonb,
  canonical_market_id text NULL
    REFERENCES public.canonical_markets(canonical_market_id),
  mapping_status text NOT NULL DEFAULT 'pending'
    CHECK (mapping_status IN ('pending','approved','rejected','deprecated')),
  mapping_method text NULL
    CHECK (mapping_method IN ('provider_code','explicit_alias','manual','suggestion')),
  source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  mapping_version integer NOT NULL DEFAULT 1 CHECK (mapping_version > 0),
  review_reason text NULL,
  created_by uuid NULL,
  reviewed_by uuid NULL,
  reviewed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (mapping_status <> 'approved' OR canonical_market_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS provider_market_aliases_lookup_idx
  ON public.provider_market_aliases
    (provider, source_market_type_id, source_market_name_normalized, mapping_status);

CREATE INDEX IF NOT EXISTS provider_market_aliases_canonical_idx
  ON public.provider_market_aliases (canonical_market_id)
  WHERE canonical_market_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS provider_market_aliases_identity_uq
  ON public.provider_market_aliases
    (provider, COALESCE(source_market_type_id, ''), COALESCE(source_market_code, ''),
     source_market_name, COALESCE(source_market_kind, ''), source_specifier_signature, mapping_version);

CREATE TABLE IF NOT EXISTS public.canonical_selections (
  canonical_selection_id text PRIMARY KEY,
  selection_family text NOT NULL,
  canonical_name text NOT NULL,
  requires_value boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'approved'
    CHECK (status IN ('draft','approved','deprecated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.provider_selection_aliases (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  source_selection_id text NULL,
  source_selection_name text NOT NULL,
  source_selection_name_normalized text NOT NULL,
  canonical_selection_id text NULL
    REFERENCES public.canonical_selections(canonical_selection_id),
  mapping_status text NOT NULL DEFAULT 'pending'
    CHECK (mapping_status IN ('pending','approved','rejected','deprecated')),
  mapping_method text NULL
    CHECK (mapping_method IN ('provider_code','explicit_alias','manual','suggestion')),
  source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  mapping_version integer NOT NULL DEFAULT 1 CHECK (mapping_version > 0),
  review_reason text NULL,
  created_by uuid NULL,
  reviewed_by uuid NULL,
  reviewed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (mapping_status <> 'approved' OR canonical_selection_id IS NOT NULL)
);

ALTER TABLE public.provider_selection_aliases
  ADD COLUMN IF NOT EXISTS source_market_type_id text;

CREATE INDEX IF NOT EXISTS provider_selection_aliases_lookup_idx
  ON public.provider_selection_aliases
    (provider, source_market_type_id, source_selection_id, source_selection_name_normalized, mapping_status);

-- Prevent duplicate provider selection mappings in the same market-type context.
CREATE UNIQUE INDEX IF NOT EXISTS provider_selection_aliases_identity_uq
  ON public.provider_selection_aliases
    (provider, COALESCE(source_market_type_id, ''), COALESCE(source_selection_id, ''), source_selection_name, mapping_version);

-- Stable generic selection identities. Dynamic player names and exact scores are
-- represented by canonical_selection_value, not by creating one alias per value.
INSERT INTO public.canonical_selections
  (canonical_selection_id, selection_family, canonical_name, requires_value)
VALUES
  ('OVER', 'total_side', 'Powyżej', false),
  ('UNDER', 'total_side', 'Poniżej', false),
  ('PARTICIPANT_A', 'participant', 'Zawodnik A', false),
  ('PARTICIPANT_B', 'participant', 'Zawodnik B', false),
  ('DRAW', 'participant', 'Remis', false),
  ('EXACT_SCORE', 'score', 'Dokładny wynik', true),
  ('PLAYER_SET_HANDICAP', 'participant_handicap', 'Handicap setowy zawodnika', true)
ON CONFLICT (canonical_selection_id) DO NOTHING;

-- Existing source records remain intact. These columns are intentionally NULL
-- until their provider alias has been reviewed and approved.
ALTER TABLE public.tennis_event_markets
  ADD COLUMN IF NOT EXISTS canonical_market_id text,
  ADD COLUMN IF NOT EXISTS canonical_line numeric(12,4),
  ADD COLUMN IF NOT EXISTS canonical_subject_player_id uuid;

ALTER TABLE public.betfan_catalog_markets
  ADD COLUMN IF NOT EXISTS canonical_market_id text,
  ADD COLUMN IF NOT EXISTS canonical_line numeric(12,4),
  ADD COLUMN IF NOT EXISTS canonical_subject_player_id uuid;

ALTER TABLE public.tennis_event_outcomes
  ADD COLUMN IF NOT EXISTS canonical_selection_id text,
  ADD COLUMN IF NOT EXISTS canonical_selection_value text,
  ADD COLUMN IF NOT EXISTS canonical_subject_player_id uuid,
  ADD COLUMN IF NOT EXISTS canonical_line numeric(12,4);

ALTER TABLE public.betfan_catalog_outcomes
  ADD COLUMN IF NOT EXISTS canonical_selection_id text,
  ADD COLUMN IF NOT EXISTS canonical_selection_value text,
  ADD COLUMN IF NOT EXISTS canonical_subject_player_id uuid,
  ADD COLUMN IF NOT EXISTS canonical_line numeric(12,4);

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.canonical_markets'::regclass AND conname = 'canonical_markets_period_number_ck') THEN
    ALTER TABLE public.canonical_markets
      ADD CONSTRAINT canonical_markets_period_number_ck
      CHECK (
        (period_type = 'set' AND period_number IS NOT NULL AND period_number BETWEEN 1 AND 5)
        OR (period_type <> 'set' AND period_number IS NULL)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tennis_event_markets'::regclass AND conname = 'tennis_event_markets_canonical_market_fk') THEN
    ALTER TABLE public.tennis_event_markets
      ADD CONSTRAINT tennis_event_markets_canonical_market_fk
      FOREIGN KEY (canonical_market_id) REFERENCES public.canonical_markets(canonical_market_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.betfan_catalog_markets'::regclass AND conname = 'betfan_catalog_markets_canonical_market_fk') THEN
    ALTER TABLE public.betfan_catalog_markets
      ADD CONSTRAINT betfan_catalog_markets_canonical_market_fk
      FOREIGN KEY (canonical_market_id) REFERENCES public.canonical_markets(canonical_market_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tennis_event_markets'::regclass AND conname = 'tennis_event_markets_canonical_player_fk') THEN
    ALTER TABLE public.tennis_event_markets
      ADD CONSTRAINT tennis_event_markets_canonical_player_fk
      FOREIGN KEY (canonical_subject_player_id) REFERENCES public.tennis_players(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.betfan_catalog_markets'::regclass AND conname = 'betfan_catalog_markets_canonical_player_fk') THEN
    ALTER TABLE public.betfan_catalog_markets
      ADD CONSTRAINT betfan_catalog_markets_canonical_player_fk
      FOREIGN KEY (canonical_subject_player_id) REFERENCES public.tennis_players(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tennis_event_outcomes'::regclass AND conname = 'tennis_event_outcomes_canonical_selection_fk') THEN
    ALTER TABLE public.tennis_event_outcomes
      ADD CONSTRAINT tennis_event_outcomes_canonical_selection_fk
      FOREIGN KEY (canonical_selection_id) REFERENCES public.canonical_selections(canonical_selection_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.betfan_catalog_outcomes'::regclass AND conname = 'betfan_catalog_outcomes_canonical_selection_fk') THEN
    ALTER TABLE public.betfan_catalog_outcomes
      ADD CONSTRAINT betfan_catalog_outcomes_canonical_selection_fk
      FOREIGN KEY (canonical_selection_id) REFERENCES public.canonical_selections(canonical_selection_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tennis_event_outcomes'::regclass AND conname = 'tennis_event_outcomes_canonical_player_fk') THEN
    ALTER TABLE public.tennis_event_outcomes
      ADD CONSTRAINT tennis_event_outcomes_canonical_player_fk
      FOREIGN KEY (canonical_subject_player_id) REFERENCES public.tennis_players(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.betfan_catalog_outcomes'::regclass AND conname = 'betfan_catalog_outcomes_canonical_player_fk') THEN
    ALTER TABLE public.betfan_catalog_outcomes
      ADD CONSTRAINT betfan_catalog_outcomes_canonical_player_fk
      FOREIGN KEY (canonical_subject_player_id) REFERENCES public.tennis_players(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tennis_event_outcomes'::regclass AND conname = 'tennis_event_outcomes_player_handicap_value_ck') THEN
    ALTER TABLE public.tennis_event_outcomes
      ADD CONSTRAINT tennis_event_outcomes_player_handicap_value_ck
      CHECK (canonical_selection_id <> 'PLAYER_SET_HANDICAP'
        OR (canonical_subject_player_id IS NOT NULL AND canonical_line IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.betfan_catalog_outcomes'::regclass AND conname = 'betfan_catalog_outcomes_player_handicap_value_ck') THEN
    ALTER TABLE public.betfan_catalog_outcomes
      ADD CONSTRAINT betfan_catalog_outcomes_player_handicap_value_ck
      CHECK (canonical_selection_id <> 'PLAYER_SET_HANDICAP'
        OR (canonical_subject_player_id IS NOT NULL AND canonical_line IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tennis_event_outcomes'::regclass AND conname = 'tennis_event_outcomes_exact_score_value_ck') THEN
    ALTER TABLE public.tennis_event_outcomes
      ADD CONSTRAINT tennis_event_outcomes_exact_score_value_ck
      CHECK (canonical_selection_id <> 'EXACT_SCORE'
        OR NULLIF(BTRIM(canonical_selection_value), '') IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.betfan_catalog_outcomes'::regclass AND conname = 'betfan_catalog_outcomes_exact_score_value_ck') THEN
    ALTER TABLE public.betfan_catalog_outcomes
      ADD CONSTRAINT betfan_catalog_outcomes_exact_score_value_ck
      CHECK (canonical_selection_id <> 'EXACT_SCORE'
        OR NULLIF(BTRIM(canonical_selection_value), '') IS NOT NULL);
  END IF;
END $migration$;

CREATE INDEX IF NOT EXISTS tennis_event_markets_canonical_line_idx
  ON public.tennis_event_markets (canonical_market_id, canonical_line)
  WHERE canonical_market_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS betfan_catalog_markets_canonical_line_idx
  ON public.betfan_catalog_markets (canonical_market_id, canonical_line)
  WHERE canonical_market_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS tennis_event_outcomes_canonical_selection_idx
  ON public.tennis_event_outcomes (canonical_selection_id)
  WHERE canonical_selection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS betfan_catalog_outcomes_canonical_selection_idx
  ON public.betfan_catalog_outcomes (canonical_selection_id)
  WHERE canonical_selection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS tennis_event_outcomes_canonical_subject_idx
  ON public.tennis_event_outcomes (canonical_subject_player_id)
  WHERE canonical_subject_player_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS betfan_catalog_outcomes_canonical_subject_idx
  ON public.betfan_catalog_outcomes (canonical_subject_player_id)
  WHERE canonical_subject_player_id IS NOT NULL;

COMMENT ON COLUMN public.tennis_event_markets.canonical_line IS
  'Shared market-level line or absolute handicap magnitude; never use it as an outcome-specific signed handicap.';
COMMENT ON COLUMN public.betfan_catalog_markets.canonical_line IS
  'Shared market-level line or absolute handicap magnitude; never use it as an outcome-specific signed handicap.';
COMMENT ON COLUMN public.tennis_event_outcomes.canonical_line IS
  'Signed line for this selection when the contract is participant-specific (e.g. set handicap).';
COMMENT ON COLUMN public.betfan_catalog_outcomes.canonical_line IS
  'Signed line for this selection when the contract is participant-specific (e.g. set handicap).';
COMMENT ON COLUMN public.tennis_event_outcomes.canonical_subject_player_id IS
  'Participant identity for a participant-specific selection; distinct from market-level subject.';
COMMENT ON COLUMN public.betfan_catalog_outcomes.canonical_subject_player_id IS
  'Participant identity for a participant-specific selection; distinct from market-level subject.';

COMMENT ON TABLE public.canonical_markets IS
  'Stable cross-provider contract identity. Line and selection are separate dimensions.';
COMMENT ON TABLE public.provider_market_aliases IS
  'Auditable provider market code/name/specifier mappings; ambiguous mappings stay pending.';
COMMENT ON TABLE public.canonical_selections IS
  'Stable semantic selection identities; dynamic values such as player IDs and exact scores are stored separately.';
COMMENT ON TABLE public.provider_selection_aliases IS
  'Auditable provider outcome label/code mappings to canonical selections.';

-- Provider Workers need read-only access to the approved dictionary at runtime.
-- Roles may be provisioned by a separate environment migration, so skip absent roles.
DO $grants$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'predyktor_sts_ingest',
    'predyktor_betfan_ingest',
    'predyktor_efortuna_ingest',
    'predyktor_lvbet_ingest',
    'predyktor_superbet_ingest',
    'predyktor_betclic_ingest'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'GRANT SELECT ON TABLE public.canonical_markets, public.canonical_selections, public.canonical_settlement_profiles, public.provider_market_aliases, public.provider_selection_aliases TO %I',
        role_name
      );
    END IF;
  END LOOP;
END $grants$;

COMMIT;
