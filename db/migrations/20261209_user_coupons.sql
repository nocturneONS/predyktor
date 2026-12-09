-- User coupons: immutable placed slips with server-calculated settlement and public ROI.
CREATE TABLE IF NOT EXISTS app_private.user_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID NOT NULL REFERENCES app_private.user_profiles(auth_user_id) ON DELETE RESTRICT,
  request_key UUID NOT NULL,
  coupon_type TEXT NOT NULL CHECK (coupon_type IN ('single','ako')),
  stake NUMERIC(6,2) NOT NULL CHECK (stake IN (0.5,1,2,3,5)),
  total_odds NUMERIC(18,6) NOT NULL CHECK (total_odds > 1),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','won','lost','void','unresolved')),
  payout NUMERIC(14,2),
  profit NUMERIC(14,2),
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(auth_user_id, request_key)
);
CREATE INDEX IF NOT EXISTS user_coupons_user_placed_idx
  ON app_private.user_coupons(auth_user_id, placed_at DESC);
CREATE INDEX IF NOT EXISTS user_coupons_status_placed_idx
  ON app_private.user_coupons(status, placed_at DESC);

CREATE TABLE IF NOT EXISTS app_private.user_coupon_legs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id UUID NOT NULL REFERENCES app_private.user_coupons(id) ON DELETE RESTRICT,
  event_id UUID NOT NULL REFERENCES public.tennis_events(id) ON DELETE RESTRICT,
  prediction_id BIGINT REFERENCES public.predictions(id) ON DELETE SET NULL,
  player_a TEXT NOT NULL,
  player_b TEXT NOT NULL,
  tournament_name TEXT,
  scheduled_at TIMESTAMPTZ,
  market_kind TEXT NOT NULL DEFAULT 'match_winner' CHECK (market_kind = 'match_winner'),
  selection_side TEXT NOT NULL CHECK (selection_side IN ('A','B')),
  selection TEXT NOT NULL,
  odds NUMERIC(10,4) NOT NULL CHECK (odds > 1 AND odds <= 1000),
  bookmaker TEXT NOT NULL,
  result_status TEXT NOT NULL DEFAULT 'pending' CHECK (result_status IN ('pending','won','lost','void','unresolved')),
  official_winner TEXT,
  official_score TEXT,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(coupon_id, event_id, market_kind)
);
CREATE INDEX IF NOT EXISTS user_coupon_legs_event_idx
  ON app_private.user_coupon_legs(event_id, result_status);
CREATE INDEX IF NOT EXISTS user_coupon_legs_prediction_idx
  ON app_private.user_coupon_legs(prediction_id) WHERE prediction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_coupon_legs_coupon_idx
  ON app_private.user_coupon_legs(coupon_id);

CREATE OR REPLACE FUNCTION app_private.guard_user_coupon_snapshot()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'placed_coupon_is_immutable';
  END IF;
  IF TG_TABLE_NAME = 'user_coupons' THEN
    IF OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id
       OR OLD.request_key IS DISTINCT FROM NEW.request_key
       OR OLD.coupon_type IS DISTINCT FROM NEW.coupon_type
       OR OLD.stake IS DISTINCT FROM NEW.stake
       OR OLD.total_odds IS DISTINCT FROM NEW.total_odds
       OR OLD.placed_at IS DISTINCT FROM NEW.placed_at THEN
      RAISE EXCEPTION 'placed_coupon_is_immutable';
    END IF;
  ELSE
    IF OLD.coupon_id IS DISTINCT FROM NEW.coupon_id
       OR OLD.event_id IS DISTINCT FROM NEW.event_id
       OR OLD.prediction_id IS DISTINCT FROM NEW.prediction_id
       OR OLD.player_a IS DISTINCT FROM NEW.player_a
       OR OLD.player_b IS DISTINCT FROM NEW.player_b
       OR OLD.tournament_name IS DISTINCT FROM NEW.tournament_name
       OR OLD.scheduled_at IS DISTINCT FROM NEW.scheduled_at
       OR OLD.market_kind IS DISTINCT FROM NEW.market_kind
       OR OLD.selection_side IS DISTINCT FROM NEW.selection_side
       OR OLD.selection IS DISTINCT FROM NEW.selection
       OR OLD.odds IS DISTINCT FROM NEW.odds
       OR OLD.bookmaker IS DISTINCT FROM NEW.bookmaker THEN
      RAISE EXCEPTION 'placed_coupon_leg_is_immutable';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS user_coupons_immutable ON app_private.user_coupons;
CREATE TRIGGER user_coupons_immutable
  BEFORE UPDATE OR DELETE ON app_private.user_coupons
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_user_coupon_snapshot();
DROP TRIGGER IF EXISTS user_coupon_legs_immutable ON app_private.user_coupon_legs;
CREATE TRIGGER user_coupon_legs_immutable
  BEFORE UPDATE OR DELETE ON app_private.user_coupon_legs
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_user_coupon_snapshot();

REVOKE ALL ON app_private.user_coupons, app_private.user_coupon_legs FROM PUBLIC;
