-- Keep only the opening snapshot in history tables; the current quote remains
-- in tennis_event_outcomes.odds / betfan_catalog_odds_current.odds.
-- This preserves the first observed price while preventing unbounded history growth.
BEGIN;

WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY outcome_id ORDER BY observed_at ASC, id ASC) AS rn
  FROM public.tennis_event_odds_history
)
DELETE FROM public.tennis_event_odds_history h
USING ranked r
WHERE h.id = r.id AND r.rn > 1;

WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY outcome_id ORDER BY observed_at ASC, id ASC) AS rn
  FROM public.betfan_catalog_odds_history
)
DELETE FROM public.betfan_catalog_odds_history h
USING ranked r
WHERE h.id = r.id AND r.rn > 1;

-- Some older outcomes may have a current price but no history row.
-- Use their current value as the best available opening baseline.
INSERT INTO public.tennis_event_odds_history(outcome_id,odds,observed_at)
SELECT o.id,o.odds,COALESCE(o.updated_at,now())
FROM public.tennis_event_outcomes o
WHERE o.odds > 1
  AND NOT EXISTS (SELECT 1 FROM public.tennis_event_odds_history h WHERE h.outcome_id=o.id);

INSERT INTO public.betfan_catalog_odds_history(outcome_id,event_id,game_id,odds,observed_at)
SELECT c.outcome_id,c.event_id,c.game_id,c.odds,COALESCE(c.observed_at,now())
FROM public.betfan_catalog_odds_current c
WHERE c.odds > 1
  AND NOT EXISTS (SELECT 1 FROM public.betfan_catalog_odds_history h WHERE h.outcome_id=c.outcome_id);

CREATE UNIQUE INDEX IF NOT EXISTS tennis_event_odds_history_one_opening_idx
  ON public.tennis_event_odds_history(outcome_id);
CREATE UNIQUE INDEX IF NOT EXISTS betfan_catalog_odds_history_one_opening_idx
  ON public.betfan_catalog_odds_history(outcome_id);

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

DROP TRIGGER IF EXISTS tennis_event_odds_history_keep_first ON public.tennis_event_odds_history;
CREATE TRIGGER tennis_event_odds_history_keep_first
  BEFORE INSERT ON public.tennis_event_odds_history
  FOR EACH ROW EXECUTE FUNCTION public.keep_first_odds_history_snapshot();

DROP TRIGGER IF EXISTS betfan_catalog_odds_history_keep_first ON public.betfan_catalog_odds_history;
CREATE TRIGGER betfan_catalog_odds_history_keep_first
  BEFORE INSERT ON public.betfan_catalog_odds_history
  FOR EACH ROW EXECUTE FUNCTION public.keep_first_odds_history_snapshot();

COMMIT;
