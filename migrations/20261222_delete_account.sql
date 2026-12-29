-- 22.12.2026: usunięcie konta przez użytkownika (RODO art. 17).
-- User API wywołuje app_private.delete_own_account(id) po sprawdzeniu sesji i potwierdzenia.
-- Usuwa profil (kaskadowo: ustawienia, ulubione, zapisane, reakcje, uprawnienia, granty, bany, moderację, polecenia),
-- dziennik kuponów (strażnik niezmienności przepuszcza tylko usunięcie konta tego właściciela)
-- oraz wpisy dzienników z identyfikatorem użytkownika. Konto admina nie może się usunąć samo.

CREATE OR REPLACE FUNCTION app_private.guard_user_coupon_snapshot()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_owner uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'user_coupons' THEN
      v_owner := OLD.auth_user_id;
    ELSE
      SELECT c.auth_user_id INTO v_owner FROM app_private.user_coupons c WHERE c.id = OLD.coupon_id;
    END IF;
    IF v_owner IS NOT NULL AND pg_catalog.current_setting('app.account_delete', true) = v_owner::text THEN
      RETURN OLD;
    END IF;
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

CREATE OR REPLACE FUNCTION app_private.delete_own_account(p_user uuid)
 RETURNS TABLE(deleted boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
#variable_conflict use_column
DECLARE
  v_role text;
  v_nil constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  SELECT p.role INTO v_role FROM app_private.user_profiles p WHERE p.auth_user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT true, 'no_profile'::text;  -- już usunięty: operacja powtarzalna
    RETURN;
  END IF;
  IF v_role = 'admin' THEN
    RETURN QUERY SELECT false, 'admin_cannot_delete'::text;
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('app.account_delete', p_user::text, true);
  DELETE FROM app_private.user_coupon_legs l USING app_private.user_coupons c WHERE l.coupon_id = c.id AND c.auth_user_id = p_user;
  DELETE FROM app_private.user_coupons WHERE auth_user_id = p_user;
  PERFORM pg_catalog.set_config('app.account_delete', '', true);
  -- Dzienniki bez klucza obcego: wpisy o tym użytkowniku znikają, jego działania jako moderatora zostają bez identyfikatora.
  DELETE FROM app_private.chat_ban_log WHERE auth_user_id = p_user;
  UPDATE app_private.chat_ban_log SET banned_by = v_nil WHERE banned_by = p_user;
  UPDATE app_private.chat_bans SET banned_by = v_nil WHERE banned_by = p_user;
  DELETE FROM app_private.chat_moderator_log WHERE auth_user_id = p_user;
  UPDATE app_private.chat_moderator_log SET actor_id = v_nil WHERE actor_id = p_user;
  DELETE FROM app_private.entitlement_audit WHERE auth_user_id = p_user;
  UPDATE app_private.entitlement_audit SET actor_user_id = NULL WHERE actor_user_id = p_user;
  DELETE FROM app_private.user_profiles WHERE auth_user_id = p_user;
  RETURN QUERY SELECT true, 'deleted'::text;
END $function$;

REVOKE ALL ON FUNCTION app_private.delete_own_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.delete_own_account(uuid) TO predyktor_user_api;
