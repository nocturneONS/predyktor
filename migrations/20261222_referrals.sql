-- 22.12.2026: program poleceń. Kod polecający = pseudonim (niezmienny). Jedno konto = jeden polecający, bez samopolecenia.
-- Nagroda: +1 miesiąc VIP dla polecającego, gdy polecony kupi VIP (min. miesięczny) — tylko płatny VIP, od razu po zakupie,
-- bez limitu. Wywołuje ją rozliczenie płatności (Etap 10) przez app_private.referral_reward(); VIP nadany przez admina się nie liczy.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.referrals (
  referred_id uuid PRIMARY KEY REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  referrer_id uuid NOT NULL REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'rewarded', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  qualified_at timestamptz,
  purchase_ref text,
  reward_grant_id bigint REFERENCES app_private.entitlement_grants(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  revoke_reason text,
  CHECK (referred_id <> referrer_id)
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON app_private.referrals(referrer_id, created_at DESC);

ALTER TABLE app_private.entitlement_grants DROP CONSTRAINT IF EXISTS entitlement_grants_source_check;
ALTER TABLE app_private.entitlement_grants ADD CONSTRAINT entitlement_grants_source_check CHECK (source = ANY (ARRAY['admin', 'order', 'subscription', 'migration', 'referral']));

-- Nagroda za polecenie: wywoływana po opłaconym zakupie VIP poleconego (min. 1 miesiąc). Idempotentna (jedna nagroda na polecenie).
-- Miesiąc dolicza się do obecnego VIP polecającego (koniec = później z: teraz / obecny koniec) + 1 miesiąc.
CREATE OR REPLACE FUNCTION app_private.referral_reward(p_referred uuid, p_purchase_ref text, p_purchase_months int)
RETURNS TABLE(referrer_id uuid, grant_id bigint, valid_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'app_private', 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE r app_private.referrals%ROWTYPE; v_until timestamptz; v_lifetime boolean; v_end timestamptz; v_grant bigint;
BEGIN
  IF p_purchase_months IS NULL OR p_purchase_months < 1 THEN RETURN; END IF;
  SELECT * INTO r FROM app_private.referrals WHERE referred_id = p_referred FOR UPDATE;
  IF NOT FOUND OR r.status <> 'registered' THEN RETURN; END IF;
  SELECT bool_or(g.ends_at IS NULL), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
    WHERE g.auth_user_id = r.referrer_id AND g.revoked_at IS NULL AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now());
  v_end := greatest(now(), COALESCE(v_until, now())) + interval '1 month';
  INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason)
    VALUES (r.referrer_id, 'referral', left(COALESCE(p_purchase_ref, ''), 200), now(), v_end, 'Nagroda za polecenie (+1 miesiąc VIP)') RETURNING id INTO v_grant;
  INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason)
    VALUES (r.referrer_id, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'referred', p_referred), 'referral reward');
  UPDATE app_private.referrals SET status = 'rewarded', qualified_at = now(), purchase_ref = left(p_purchase_ref, 200), reward_grant_id = v_grant WHERE referred_id = p_referred;
  RETURN QUERY SELECT r.referrer_id, v_grant, x.valid_until FROM app_private.recompute_entitlement(r.referrer_id) x;
END $$;

-- Cofnięcie (nadużycie albo zwrot zakupu): unieważnia nagrodę i przelicza VIP polecającego.
CREATE OR REPLACE FUNCTION app_private.admin_revoke_referral(p_referred uuid, p_reason text, p_actor uuid)
RETURNS TABLE(status text, revoked_grant bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'app_private', 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE r app_private.referrals%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'a reason is required' USING ERRCODE = 'invalid_parameter_value'; END IF;
  SELECT * INTO r FROM app_private.referrals WHERE referred_id = p_referred FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'referral not found' USING ERRCODE = 'no_data_found'; END IF;
  IF r.reward_grant_id IS NOT NULL THEN
    UPDATE app_private.entitlement_grants SET revoked_at = now(), revoked_by = p_actor, revoke_reason = left(btrim(p_reason), 500)
      WHERE id = r.reward_grant_id AND revoked_at IS NULL;
    PERFORM app_private.recompute_entitlement(r.referrer_id);
  END IF;
  UPDATE app_private.referrals SET status = 'revoked', revoked_at = now(), revoke_reason = left(btrim(p_reason), 500) WHERE referred_id = p_referred;
  RETURN QUERY SELECT 'revoked'::text, r.reward_grant_id;
END $$;

REVOKE ALL ON FUNCTION app_private.referral_reward(uuid, text, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.admin_revoke_referral(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.admin_revoke_referral(uuid, text, uuid) TO predyktor_admin_api;
GRANT SELECT, INSERT ON app_private.referrals TO predyktor_user_api;
GRANT SELECT ON app_private.referrals TO predyktor_admin_api;
COMMIT;
