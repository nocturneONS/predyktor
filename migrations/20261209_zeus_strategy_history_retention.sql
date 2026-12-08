-- Keep published Zeus picks as an immutable history even after source prediction,
-- market or outcome rows are pruned by normal retention.
ALTER TABLE public.zeus_strategy_picks
  DROP CONSTRAINT IF EXISTS zeus_strategy_picks_prediction_id_fkey,
  DROP CONSTRAINT IF EXISTS zeus_strategy_picks_market_id_fkey,
  DROP CONSTRAINT IF EXISTS zeus_strategy_picks_outcome_id_fkey;

ALTER TABLE public.zeus_strategy_picks
  ADD COLUMN IF NOT EXISTS player_a TEXT,
  ADD COLUMN IF NOT EXISTS player_b TEXT,
  ADD COLUMN IF NOT EXISTS tour TEXT,
  ADD COLUMN IF NOT EXISTS tourney_name TEXT,
  ADD COLUMN IF NOT EXISTS kickoff_utc TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS decision_reason TEXT,
  ADD COLUMN IF NOT EXISTS underdog_drop_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS available_bookmakers INTEGER NOT NULL DEFAULT 0;
