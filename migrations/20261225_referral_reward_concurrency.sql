-- 25.12.2026: dwie nagrody za polecenie naliczone w tej samej chwili dawały polecającemu jeden miesiąc zamiast dwóch.
-- Funkcja jak w 20261222_referrals.sql, z blokadą konta polecającego i czasem odczytanym już po blokadzie.
BEGIN;
CREATE OR REPLACE FUNCTION app_private.referral_reward(p_referred uuid, p_purchase_ref text, p_purchase_months int)
RETURNS TABLE(referrer_id uuid, grant_id bigint, valid_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'app_private', 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE r app_private.referrals%ROWTYPE; v_until timestamptz; v_lifetime boolean; v_end timestamptz; v_grant bigint;
BEGIN
  IF p_purchase_months IS NULL OR p_purchase_months < 1 THEN RETURN; END IF;
  SELECT * INTO r FROM app_private.referrals WHERE referred_id = p_referred FOR UPDATE;
  IF NOT FOUND OR r.status <> 'registered' THEN RETURN; END IF;
  -- Dwie osoby z jednego polecenia mogą zapłacić w tej samej chwili: nagrody liczymy po kolei.
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = r.referrer_id FOR UPDATE;
  SELECT bool_or(g.ends_at IS NULL), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
    WHERE g.auth_user_id = r.referrer_id AND g.revoked_at IS NULL AND g.starts_at <= clock_timestamp() AND (g.ends_at IS NULL OR g.ends_at > now());
  v_end := greatest(now(), COALESCE(v_until, now())) + interval '1 month';
  INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason)
    VALUES (r.referrer_id, 'referral', left(COALESCE(p_purchase_ref, ''), 200), now(), v_end, 'Nagroda za polecenie (+1 miesiąc VIP)') RETURNING id INTO v_grant;
  INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason)
    VALUES (r.referrer_id, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'referred', p_referred), 'referral reward');
  UPDATE app_private.referrals SET status = 'rewarded', qualified_at = now(), purchase_ref = left(p_purchase_ref, 200), reward_grant_id = v_grant WHERE referred_id = p_referred;
  RETURN QUERY SELECT r.referrer_id, v_grant, x.valid_until FROM app_private.recompute_entitlement(r.referrer_id) x;
END $$;
REVOKE ALL ON FUNCTION app_private.referral_reward(uuid, text, int) FROM PUBLIC;
COMMIT;
