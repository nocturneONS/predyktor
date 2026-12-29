-- Cofnięcie 20261222_delete_account: usuwa funkcję i przywraca bezwarunkowy strażnik kuponów.
DROP FUNCTION IF EXISTS app_private.delete_own_account(uuid);
CREATE OR REPLACE FUNCTION app_private.guard_user_coupon_snapshot()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
END $function$;
