-- Additive, reversible catalogue approval markers. Existing market/outcome history is retained.
BEGIN;

ALTER TABLE public.tennis_event_markets
  ADD COLUMN IF NOT EXISTS approved_market_kind text;

ALTER TABLE public.betfan_catalog_markets
  ADD COLUMN IF NOT EXISTS approved_market_kind text;

ALTER TABLE public.tennis_event_outcomes
  ADD COLUMN IF NOT EXISTS approved_selection boolean NOT NULL DEFAULT false;

ALTER TABLE public.betfan_catalog_outcomes
  ADD COLUMN IF NOT EXISTS approved_selection boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS tennis_event_markets_approved_kind_idx
  ON public.tennis_event_markets (event_provider_id, approved_market_kind)
  WHERE approved_market_kind IS NOT NULL;

CREATE INDEX IF NOT EXISTS betfan_catalog_markets_approved_kind_idx
  ON public.betfan_catalog_markets (event_id, approved_market_kind)
  WHERE approved_market_kind IS NOT NULL;

CREATE INDEX IF NOT EXISTS tennis_event_outcomes_approved_idx
  ON public.tennis_event_outcomes (market_id, approved_selection) WHERE approved_selection = true;

CREATE INDEX IF NOT EXISTS betfan_catalog_outcomes_approved_idx
  ON public.betfan_catalog_outcomes (game_id, approved_selection) WHERE approved_selection = true;

COMMIT;

-- Rollback (only if needed):
-- DROP INDEX IF EXISTS public.tennis_event_markets_approved_kind_idx;
-- DROP INDEX IF EXISTS public.betfan_catalog_markets_approved_kind_idx;
-- ALTER TABLE public.tennis_event_markets DROP COLUMN IF EXISTS approved_market_kind;
-- ALTER TABLE public.betfan_catalog_markets DROP COLUMN IF EXISTS approved_market_kind;
-- DROP INDEX IF EXISTS public.tennis_event_outcomes_approved_idx;
-- DROP INDEX IF EXISTS public.betfan_catalog_outcomes_approved_idx;
-- ALTER TABLE public.tennis_event_outcomes DROP COLUMN IF EXISTS approved_selection;
-- ALTER TABLE public.betfan_catalog_outcomes DROP COLUMN IF EXISTS approved_selection;
