-- Store the opening quote separately and allow the odds history table to
-- retain every subsequent price change for each outcome.
--
-- tennis_event_odds_first_update is the immutable first observed quote.
-- tennis_event_odds_history is the append-only series of changed quotes.
DROP TRIGGER IF EXISTS tennis_event_odds_history_keep_first
  ON public.tennis_event_odds_history;

DROP INDEX IF EXISTS public.tennis_event_odds_history_one_opening_idx;

CREATE INDEX IF NOT EXISTS tennis_event_odds_history_outcome_time_idx
  ON public.tennis_event_odds_history(outcome_id, observed_at DESC, id DESC);
