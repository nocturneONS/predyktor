-- Retain one opening snapshot per outcome. Current prices are already stored in
-- tennis_event_outcomes.odds / betfan_catalog_odds_current.odds.
-- Keep the earliest historical quote, backfill outcomes with no history, then
-- enforce one opening row per outcome. Future writes use ON CONFLICT DO NOTHING.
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
