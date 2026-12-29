-- OwlTips Phase 1 (OT-11, OT-12, OT-13, OT-15).
--
-- OT-11  A tip can only be published with a complete publication snapshot:
--        odds (> 1), odds source, canonical market, selection label.
-- OT-12  A void settlement carries its reason (retirement, cancelled,
--        walkover, other); the history can show "zakończony kreczem" etc.
-- OT-13  public.published_tip_history: every settled or withdrawn tip, both
--        access tiers, with the frozen publication data and its latest
--        settlement. The User API reads only this view (no table access).
-- OT-15  Premium is granted through app_private.entitlement_grants;
--        app_private.user_entitlements is derived from active grants by
--        app_private.recompute_entitlement(); every change is audited.
--
-- Rollback (in this order):
--   DROP VIEW IF EXISTS public.published_tip_history;
--   DROP FUNCTION IF EXISTS app_private.admin_set_premium(uuid, timestamptz, text, uuid);
--   DROP FUNCTION IF EXISTS app_private.admin_revoke_premium(uuid, text, uuid);
--   DROP FUNCTION IF EXISTS app_private.recompute_entitlement(uuid);
--   ALTER TABLE public.published_tip_settlements DROP CONSTRAINT IF EXISTS published_tip_settlements_void_reason_ck,
--     DROP COLUMN IF EXISTS void_reason;
--   re-run 20261218_published_tips_immutability_and_entitlements.sql for the previous guard.
--   (entitlement_grants / entitlement_audit are history; keep them.)

BEGIN;

-- OT-12 ---------------------------------------------------------------------
ALTER TABLE public.published_tip_settlements
  ADD COLUMN IF NOT EXISTS void_reason TEXT;
ALTER TABLE public.published_tip_settlements
  DROP CONSTRAINT IF EXISTS published_tip_settlements_void_reason_ck;
ALTER TABLE public.published_tip_settlements
  ADD CONSTRAINT published_tip_settlements_void_reason_ck CHECK (
    (result = 'void' AND void_reason IS NOT NULL
       AND void_reason IN ('retirement','cancelled','walkover','other'))
    OR (result <> 'void' AND void_reason IS NULL));

-- OT-11: guard also checks the publication snapshot -------------------------
CREATE OR REPLACE FUNCTION public.published_tip_snapshot_problem(p_snapshot jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT CASE
    WHEN p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN 'snapshot must be an object'
    WHEN jsonb_typeof(p_snapshot->'odds') <> 'number' OR (p_snapshot->>'odds')::numeric <= 1 THEN 'snapshot.odds must be a number above 1'
    WHEN COALESCE(btrim(p_snapshot->>'odds_source'), '') = '' THEN 'snapshot.odds_source is required'
    WHEN COALESCE(btrim(p_snapshot->>'canonical_market_id'), '') = '' THEN 'snapshot.canonical_market_id is required'
    WHEN COALESCE(btrim(p_snapshot->>'selection_label'), '') = '' THEN 'snapshot.selection_label is required'
    ELSE NULL END
$fn$;

CREATE OR REPLACE FUNCTION public.published_tips_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_correction boolean := current_setting('predyktor.tip_correction', true) = 'on';
  v_content_changed boolean;
  v_problem text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'published tip % cannot be deleted (status %)', OLD.id, OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft') THEN
      v_problem := public.published_tip_snapshot_problem(NEW.publication_snapshot);
      IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION 'tip cannot be published: %', v_problem USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('published', 'withdrawn'))
    OR (OLD.status = 'published' AND NEW.status IN ('settled', 'withdrawn'))
  ) THEN
    RAISE EXCEPTION 'tip % status change % -> % is not allowed', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'draft' AND NEW.status = 'published' THEN
    v_problem := public.published_tip_snapshot_problem(NEW.publication_snapshot);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'tip % cannot be published: %', OLD.id, v_problem USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF OLD.status = 'draft' THEN
    RETURN NEW;
  END IF;

  IF NEW.event_id IS DISTINCT FROM OLD.event_id
     OR NEW.source_model_family IS DISTINCT FROM OLD.source_model_family
     OR NEW.source_prediction_ref IS DISTINCT FROM OLD.source_prediction_ref
     OR NEW.tip_type IS DISTINCT FROM OLD.tip_type
     OR NEW.access_tier IS DISTINCT FROM OLD.access_tier
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.published_at IS DISTINCT FROM OLD.published_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'tip % identity fields are immutable after publication', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- The publication odds and their source are never corrected, not even
  -- through a correction: settlement and history are based on them.
  IF (NEW.publication_snapshot->'odds') IS DISTINCT FROM (OLD.publication_snapshot->'odds')
     OR (NEW.publication_snapshot->'odds_source') IS DISTINCT FROM (OLD.publication_snapshot->'odds_source') THEN
    RAISE EXCEPTION 'tip % publication odds are frozen', OLD.id USING ERRCODE = 'check_violation';
  END IF;

  v_content_changed := NEW.market_key IS DISTINCT FROM OLD.market_key
    OR NEW.selection_key IS DISTINCT FROM OLD.selection_key
    OR NEW.line_value IS DISTINCT FROM OLD.line_value
    OR NEW.publication_snapshot IS DISTINCT FROM OLD.publication_snapshot
    OR NEW.analysis_text IS DISTINCT FROM OLD.analysis_text
    OR NEW.analysis_metadata IS DISTINCT FROM OLD.analysis_metadata;
  IF v_content_changed AND NOT v_correction THEN
    RAISE EXCEPTION 'tip % is published; change it through app_private.correct_published_tip', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_content_changed THEN
    v_problem := public.published_tip_snapshot_problem(NEW.publication_snapshot);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'correction would break the snapshot: %', v_problem USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS published_tips_guard ON public.published_tips;
CREATE TRIGGER published_tips_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.published_tips
  FOR EACH ROW EXECUTE FUNCTION public.published_tips_guard();

-- OT-13: public history -----------------------------------------------------
CREATE OR REPLACE VIEW public.published_tip_history AS
SELECT p.id,
       p.tip_type,
       p.access_tier,
       p.status,
       p.published_at,
       p.event_id,
       e.scheduled_at,
       e.tournament_name,
       e.competition_label,
       e.surface,
       pa.display_name AS player_a,
       pb.display_name AS player_b,
       COALESCE(p.publication_snapshot->>'canonical_market_id', p.market_key) AS market,
       p.selection_key,
       p.publication_snapshot->>'selection_label' AS selection_label,
       p.line_value,
       CASE WHEN jsonb_typeof(p.publication_snapshot->'odds') = 'number'
            THEN (p.publication_snapshot->>'odds')::numeric END AS publication_odds,
       p.publication_snapshot->>'odds_source' AS odds_source,
       p.analysis_text,
       author.display_name AS author,
       1 + COALESCE((SELECT count(*) FROM public.published_tip_revisions r WHERE r.tip_id = p.id), 0)::int AS version,
       latest.result,
       latest.void_reason,
       latest.revision AS settlement_revision,
       latest.settled_at,
       withdrawn.reason AS withdrawal_reason,
       withdrawn.created_at AS withdrawn_at
FROM public.published_tips p
JOIN public.tennis_events e ON e.id = p.event_id
JOIN public.tennis_players pa ON pa.id = e.player_a_id
JOIN public.tennis_players pb ON pb.id = e.player_b_id
LEFT JOIN app_private.user_profiles author ON author.auth_user_id = p.created_by
LEFT JOIN LATERAL (
  SELECT s.result, s.void_reason, s.revision, s.settled_at
  FROM public.published_tip_settlements s
  WHERE s.tip_id = p.id ORDER BY s.revision DESC LIMIT 1
) latest ON true
LEFT JOIN LATERAL (
  SELECT a.reason, a.created_at FROM public.published_tip_audit a
  WHERE a.tip_id = p.id AND a.action = 'withdrawn' ORDER BY a.created_at DESC LIMIT 1
) withdrawn ON true
WHERE p.status IN ('settled', 'withdrawn')
  AND p.tip_type <> 'strategic_value';

REVOKE ALL ON public.published_tip_history FROM PUBLIC;

-- OT-15: grants -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_private.entitlement_grants (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  auth_user_id UUID NOT NULL REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('admin','order','subscription','migration')),
  source_ref TEXT,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  created_by UUID REFERENCES app_private.user_profiles(auth_user_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES app_private.user_profiles(auth_user_id) ON DELETE SET NULL,
  revoke_reason TEXT,
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS entitlement_grants_source_ref_uq
  ON app_private.entitlement_grants (source, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS entitlement_grants_user_idx ON app_private.entitlement_grants (auth_user_id);

CREATE TABLE IF NOT EXISTS app_private.entitlement_audit (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  auth_user_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('granted','revoked','recomputed','migrated')),
  grant_id BIGINT,
  before_state JSONB,
  after_state JSONB,
  reason TEXT,
  actor_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON app_private.entitlement_grants, app_private.entitlement_audit FROM PUBLIC;

-- Derives user_entitlements from grants. Premium while any non-revoked grant
-- covers now; valid_until = latest end among active grants (NULL = lifetime).
CREATE OR REPLACE FUNCTION app_private.recompute_entitlement(p_user uuid)
RETURNS TABLE (plan text, valid_until timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $fn$
DECLARE
  v_active boolean;
  v_lifetime boolean;
  v_until timestamptz;
  v_source text;
  v_before jsonb;
BEGIN
  SELECT to_jsonb(e) INTO v_before FROM app_private.user_entitlements e WHERE e.auth_user_id = p_user;
  SELECT bool_or(true), bool_or(g.ends_at IS NULL), max(g.ends_at),
         (array_agg(g.source ORDER BY g.ends_at DESC NULLS FIRST))[1]
    INTO v_active, v_lifetime, v_until, v_source
  FROM app_private.entitlement_grants g
  WHERE g.auth_user_id = p_user AND g.revoked_at IS NULL
    AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now());

  IF COALESCE(v_active, false) THEN
    INSERT INTO app_private.user_entitlements (auth_user_id, plan, valid_until, source, updated_at)
    VALUES (p_user, 'premium', CASE WHEN v_lifetime THEN NULL ELSE v_until END,
            CASE WHEN v_source IN ('order','subscription') THEN 'subscription' ELSE 'admin' END, now())
    ON CONFLICT (auth_user_id) DO UPDATE
      SET plan = EXCLUDED.plan, valid_until = EXCLUDED.valid_until, source = EXCLUDED.source, updated_at = now();
  ELSE
    INSERT INTO app_private.user_entitlements (auth_user_id, plan, valid_until, source, updated_at)
    VALUES (p_user, 'free', NULL, 'admin', now())
    ON CONFLICT (auth_user_id) DO UPDATE
      SET plan = 'free', valid_until = NULL, source = 'admin', updated_at = now();
  END IF;

  INSERT INTO app_private.entitlement_audit (auth_user_id, action, before_state, after_state)
  SELECT p_user, 'recomputed', v_before, to_jsonb(e) FROM app_private.user_entitlements e WHERE e.auth_user_id = p_user;

  RETURN QUERY SELECT e.plan, e.valid_until FROM app_private.user_entitlements e WHERE e.auth_user_id = p_user;
END
$fn$;

-- Admin: give Premium until p_ends_at (NULL = without end), replacing earlier
-- admin grants of this user. Reason is mandatory; everything is audited.
CREATE OR REPLACE FUNCTION app_private.admin_set_premium(p_user uuid, p_ends_at timestamptz, p_reason text, p_actor uuid)
RETURNS TABLE (plan text, valid_until timestamptz, grant_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $fn$
DECLARE
  v_grant bigint;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'a reason is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_ends_at IS NOT NULL AND p_ends_at <= now() THEN
    RAISE EXCEPTION 'end date must be in the future' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_private.user_profiles WHERE auth_user_id = p_user) THEN
    RAISE EXCEPTION 'user % not found', p_user USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE app_private.entitlement_grants
     SET revoked_at = now(), revoked_by = p_actor, revoke_reason = 'replaced by a new admin grant'
   WHERE auth_user_id = p_user AND source IN ('admin','migration') AND revoked_at IS NULL;
  INSERT INTO app_private.entitlement_grants (auth_user_id, source, starts_at, ends_at, reason, created_by)
  VALUES (p_user, 'admin', now(), p_ends_at, left(btrim(p_reason), 500), p_actor)
  RETURNING id INTO v_grant;
  INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason, actor_user_id)
  VALUES (p_user, 'granted', v_grant, jsonb_build_object('ends_at', p_ends_at), left(btrim(p_reason), 500), p_actor);
  RETURN QUERY SELECT r.plan, r.valid_until, v_grant FROM app_private.recompute_entitlement(p_user) r;
END
$fn$;

-- Admin: take away Premium granted by an admin. Paid grants are not touched
-- (refunds are handled by the payment flow, Stage 10).
CREATE OR REPLACE FUNCTION app_private.admin_revoke_premium(p_user uuid, p_reason text, p_actor uuid)
RETURNS TABLE (plan text, valid_until timestamptz, revoked integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $fn$
DECLARE
  v_count integer;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'a reason is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE app_private.entitlement_grants
     SET revoked_at = now(), revoked_by = p_actor, revoke_reason = left(btrim(p_reason), 500)
   WHERE auth_user_id = p_user AND source IN ('admin','migration') AND revoked_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  INSERT INTO app_private.entitlement_audit (auth_user_id, action, after_state, reason, actor_user_id)
  VALUES (p_user, 'revoked', jsonb_build_object('grants_revoked', v_count), left(btrim(p_reason), 500), p_actor);
  RETURN QUERY SELECT r.plan, r.valid_until, v_count FROM app_private.recompute_entitlement(p_user) r;
END
$fn$;

REVOKE ALL ON FUNCTION app_private.recompute_entitlement(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.admin_set_premium(uuid, timestamptz, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.admin_revoke_premium(uuid, text, uuid) FROM PUBLIC;

-- Existing Premium rows become grants (once).
INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason)
SELECT e.auth_user_id, 'migration', 'user_entitlements:' || e.auth_user_id::text,
       LEAST(COALESCE(e.updated_at, now()), now()) - interval '1 second', e.valid_until,
       'migrated from user_entitlements (' || e.source || ')'
FROM app_private.user_entitlements e
WHERE e.plan = 'premium' AND (e.valid_until IS NULL OR e.valid_until > now())
ON CONFLICT DO NOTHING;
INSERT INTO app_private.entitlement_audit (auth_user_id, action, reason)
SELECT g.auth_user_id, 'migrated', g.reason FROM app_private.entitlement_grants g
WHERE g.source = 'migration'
  AND NOT EXISTS (SELECT 1 FROM app_private.entitlement_audit a WHERE a.auth_user_id = g.auth_user_id AND a.action = 'migrated');

DO $grants$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['predyktor_user_api', 'predyktor_user_api_test'] LOOP
    IF to_regrole(v_role) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.published_tip_history TO %I', v_role);
    END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['predyktor_admin_api', 'predyktor_admin_test'] LOOP
    IF to_regrole(v_role) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.published_tip_history TO %I', v_role);
      EXECUTE format('GRANT EXECUTE ON FUNCTION app_private.admin_set_premium(uuid, timestamptz, text, uuid) TO %I', v_role);
      EXECUTE format('GRANT EXECUTE ON FUNCTION app_private.admin_revoke_premium(uuid, text, uuid) TO %I', v_role);
      EXECUTE format('GRANT SELECT ON app_private.entitlement_grants, app_private.entitlement_audit TO %I', v_role);
      -- Plans change only through the audited functions from now on.
      EXECUTE format('REVOKE INSERT, UPDATE ON app_private.user_entitlements FROM %I', v_role);
    END IF;
  END LOOP;
END
$grants$;

COMMIT;
