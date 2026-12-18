-- Reconcile canonical market dictionary schema across fresh installs and
-- partially-applied staging deployments. Additive except for removing the
-- known permissive legacy period CHECK; no aliases are approved/backfilled.
-- This migration is safe to re-run and intentionally aborts on duplicate
-- provider-selection identities rather than deleting or choosing mappings.

BEGIN;

-- Ensure the latest generic selection vocabulary is present.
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

-- Provider outcome aliases must be scoped by source market type. A selection
-- label such as "Over" is not globally unique across different market types.
ALTER TABLE public.provider_selection_aliases
  ADD COLUMN IF NOT EXISTS source_market_type_id text;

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

-- Remove only the known legacy constraint. Its CHECK expression evaluates to
-- NULL (and therefore passes) for a set market with a NULL period_number.
ALTER TABLE public.canonical_markets
  DROP CONSTRAINT IF EXISTS canonical_markets_check;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.canonical_markets'::regclass
      AND conname = 'canonical_markets_period_number_ck'
  ) THEN
    ALTER TABLE public.canonical_markets
      ADD CONSTRAINT canonical_markets_period_number_ck
      CHECK (
        (period_type = 'set' AND period_number IS NOT NULL AND period_number BETWEEN 1 AND 5)
        OR (period_type <> 'set' AND period_number IS NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.tennis_event_outcomes'::regclass
      AND conname = 'tennis_event_outcomes_canonical_selection_fk'
  ) THEN
    ALTER TABLE public.tennis_event_outcomes
      ADD CONSTRAINT tennis_event_outcomes_canonical_selection_fk
      FOREIGN KEY (canonical_selection_id)
      REFERENCES public.canonical_selections(canonical_selection_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.betfan_catalog_outcomes'::regclass
      AND conname = 'betfan_catalog_outcomes_canonical_selection_fk'
  ) THEN
    ALTER TABLE public.betfan_catalog_outcomes
      ADD CONSTRAINT betfan_catalog_outcomes_canonical_selection_fk
      FOREIGN KEY (canonical_selection_id)
      REFERENCES public.canonical_selections(canonical_selection_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.tennis_event_outcomes'::regclass
      AND conname = 'tennis_event_outcomes_canonical_player_fk'
  ) THEN
    ALTER TABLE public.tennis_event_outcomes
      ADD CONSTRAINT tennis_event_outcomes_canonical_player_fk
      FOREIGN KEY (canonical_subject_player_id)
      REFERENCES public.tennis_players(id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.betfan_catalog_outcomes'::regclass
      AND conname = 'betfan_catalog_outcomes_canonical_player_fk'
  ) THEN
    ALTER TABLE public.betfan_catalog_outcomes
      ADD CONSTRAINT betfan_catalog_outcomes_canonical_player_fk
      FOREIGN KEY (canonical_subject_player_id)
      REFERENCES public.tennis_players(id);
  END IF;
END $migration$;

-- Detect duplicates before creating the unique index. Never auto-delete or
-- auto-select one alias when two records claim the same provider identity.
DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.provider_selection_aliases
    GROUP BY provider,
      COALESCE(source_market_type_id, ''),
      COALESCE(source_selection_id, ''),
      source_selection_name,
      mapping_version
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot create provider_selection_aliases_identity_uq: duplicate provider selection identities require manual review';
  END IF;
END $preflight$;

CREATE UNIQUE INDEX IF NOT EXISTS provider_selection_aliases_identity_uq
  ON public.provider_selection_aliases
    (provider, COALESCE(source_market_type_id, ''),
     COALESCE(source_selection_id, ''), source_selection_name, mapping_version);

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

COMMENT ON COLUMN public.tennis_event_outcomes.canonical_line IS
  'Signed line for this selection when the contract is participant-specific (e.g. set handicap).';
COMMENT ON COLUMN public.betfan_catalog_outcomes.canonical_line IS
  'Signed line for this selection when the contract is participant-specific (e.g. set handicap).';
COMMENT ON COLUMN public.tennis_event_outcomes.canonical_subject_player_id IS
  'Participant identity for a participant-specific selection; distinct from market-level subject.';
COMMENT ON COLUMN public.betfan_catalog_outcomes.canonical_subject_player_id IS
  'Participant identity for a participant-specific selection; distinct from market-level subject.';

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
