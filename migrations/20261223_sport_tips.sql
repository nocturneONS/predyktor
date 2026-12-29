-- 23.12.2026 (decyzja właściciela): typy z piłki, NBA, NHL i CS2 oraz ich automatyczne rozliczanie. Tenis działa bez zmian.
-- Typ ma dokładnie jeden mecz: tenisowy (event_id) albo z innej dyscypliny (match_id).
CREATE TABLE IF NOT EXISTS public.sport_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sport text NOT NULL CHECK (sport IN ('football','nba','nhl','cs2')), match_key text NOT NULL, league text NOT NULL,
  home text NOT NULL, away text NOT NULL, home_key text NOT NULL, away_key text NOT NULL CHECK (away_key <> home_key),
  start_at timestamptz NOT NULL, refs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(refs) = 'array'),
  -- {"status":"final|cancelled|walkover","home":2,"away":1,"home60":null,"away60":null,"source":"…"}
  result jsonb CHECK (result IS NULL OR (jsonb_typeof(result) = 'object' AND result->>'status' IN ('final','cancelled','walkover'))),
  result_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sport, match_key)
);
CREATE INDEX IF NOT EXISTS sport_matches_start ON public.sport_matches (sport, start_at);
REVOKE ALL ON public.sport_matches FROM PUBLIC;
GRANT SELECT ON public.sport_matches TO predyktor_user_api, predyktor_admin_api, predyktor_pipeline;
GRANT INSERT, UPDATE ON public.sport_matches TO predyktor_admin_api, predyktor_pipeline;

ALTER TABLE public.published_tips ADD COLUMN IF NOT EXISTS match_id uuid REFERENCES public.sport_matches(id) ON DELETE RESTRICT;
ALTER TABLE public.published_tips ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE public.published_tips DROP CONSTRAINT IF EXISTS published_tips_one_match;
ALTER TABLE public.published_tips ADD CONSTRAINT published_tips_one_match CHECK (num_nonnulls(event_id, match_id) = 1);
CREATE INDEX IF NOT EXISTS published_tips_match ON public.published_tips (match_id) WHERE match_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.published_tips_match_guard()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF OLD.status <> 'draft' AND NEW.match_id IS DISTINCT FROM OLD.match_id THEN
    RAISE EXCEPTION 'tip % identity fields are immutable after publication', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS published_tips_match_guard ON public.published_tips;
CREATE TRIGGER published_tips_match_guard BEFORE UPDATE OF match_id ON public.published_tips FOR EACH ROW EXECUTE FUNCTION public.published_tips_match_guard();

-- Głosowanie zamyka się ze startem meczu w każdej dyscyplinie.
CREATE OR REPLACE FUNCTION app_private.enforce_tip_vote_window()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_tip uuid;
  v_starts timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    v_tip := OLD.tip_id;
  ELSE
    v_tip := NEW.tip_id;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tip_id <> OLD.tip_id OR NEW.auth_user_id <> OLD.auth_user_id) THEN
    RAISE EXCEPTION 'vote_keys_immutable' USING ERRCODE = 'P0001';
  END IF;
  SELECT COALESCE(e.scheduled_at, m.start_at) INTO v_starts
  FROM public.published_tips p
  LEFT JOIN public.tennis_events e ON e.id = p.event_id
  LEFT JOIN public.sport_matches m ON m.id = p.match_id
  WHERE p.id = v_tip;
  IF v_starts IS NULL OR v_starts <= now() THEN
    RAISE EXCEPTION 'voting_closed' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
  RETURN NEW;
END $function$;

-- Historia (a z niej ranking sów) obejmuje wszystkie dyscypliny. Nowe kolumny tylko na końcu.
CREATE OR REPLACE VIEW public.published_tip_history AS
SELECT p.id, p.tip_type, p.access_tier, p.status, p.published_at, p.event_id,
  COALESCE(e.scheduled_at, sm.start_at) AS scheduled_at, COALESCE(e.tournament_name, sm.league) AS tournament_name, e.competition_label, e.surface,
  COALESCE(pa.display_name, sm.home) AS player_a, COALESCE(pb.display_name, sm.away) AS player_b,
  COALESCE(p.publication_snapshot ->> 'canonical_market_id', p.market_key) AS market, p.selection_key,
  p.publication_snapshot ->> 'selection_label' AS selection_label, p.line_value,
  CASE WHEN jsonb_typeof(p.publication_snapshot -> 'odds') = 'number' THEN (p.publication_snapshot ->> 'odds')::numeric ELSE NULL::numeric END AS publication_odds,
  p.publication_snapshot ->> 'odds_source' AS odds_source, p.analysis_text, author.display_name AS author,
  1 + COALESCE((SELECT count(*) FROM public.published_tip_revisions r WHERE r.tip_id = p.id), 0::bigint)::integer AS version,
  latest.result, latest.void_reason, latest.revision AS settlement_revision, latest.settled_at,
  withdrawn.reason AS withdrawal_reason, withdrawn.created_at AS withdrawn_at,
  COALESCE(sm.sport, 'tennis') AS sport, p.match_id
FROM public.published_tips p
  LEFT JOIN public.tennis_events e ON e.id = p.event_id
  LEFT JOIN public.tennis_players pa ON pa.id = e.player_a_id
  LEFT JOIN public.tennis_players pb ON pb.id = e.player_b_id
  LEFT JOIN public.sport_matches sm ON sm.id = p.match_id
  LEFT JOIN app_private.user_profiles author ON author.auth_user_id = p.created_by
  LEFT JOIN LATERAL (SELECT s.result, s.void_reason, s.revision, s.settled_at FROM public.published_tip_settlements s WHERE s.tip_id = p.id ORDER BY s.revision DESC LIMIT 1) latest ON true
  LEFT JOIN LATERAL (SELECT a.reason, a.created_at FROM public.published_tip_audit a WHERE a.tip_id = p.id AND a.action = 'withdrawn' ORDER BY a.created_at DESC LIMIT 1) withdrawn ON true
WHERE p.status IN ('settled', 'withdrawn') AND p.tip_type <> 'strategic_value';

-- Wynik typu; brak wiersza = nie da się pewnie rozliczyć (decyduje admin). Rynki z końcówką _60 liczą się po 60 minutach (NHL).
CREATE OR REPLACE FUNCTION app_private.sport_tip_outcome(p_market text, p_selection text, p_line numeric, p_result jsonb)
 RETURNS TABLE(result text, void_reason text)
 LANGUAGE plpgsql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_status text := p_result->>'status'; v_reg boolean := p_market LIKE '%\_60'; v_kind text;
  h int; a int; d numeric;
BEGIN
  IF v_status IN ('cancelled','walkover') THEN RETURN QUERY SELECT 'void'::text, v_status; RETURN; END IF;
  IF v_status IS DISTINCT FROM 'final' THEN RETURN; END IF;
  h := (p_result->>CASE WHEN v_reg THEN 'home60' ELSE 'home' END)::int;
  a := (p_result->>CASE WHEN v_reg THEN 'away60' ELSE 'away' END)::int;
  IF h IS NULL OR a IS NULL THEN RETURN; END IF;
  v_kind := CASE regexp_replace(p_market, '_60$', '')
    WHEN 'FOOTBALL_1X2' THEN 'winner' WHEN 'NBA_WINNER' THEN 'winner' WHEN 'NHL_WINNER' THEN 'winner' WHEN 'CS2_WINNER' THEN 'winner'
    WHEN 'NBA_HANDICAP' THEN 'handicap' WHEN 'NHL_HANDICAP' THEN 'handicap' WHEN 'CS2_HANDICAP_MAPS' THEN 'handicap'
    WHEN 'FOOTBALL_TOTAL_GOALS' THEN 'total' WHEN 'NBA_TOTAL_POINTS' THEN 'total' WHEN 'NHL_TOTAL_GOALS' THEN 'total' WHEN 'CS2_TOTAL_MAPS' THEN 'total'
    WHEN 'FOOTBALL_BTTS' THEN 'btts' END;
  IF v_kind = 'winner' AND p_selection IN ('home','away') THEN
    -- Remis przegrywa typ tylko tam, gdzie remis był osobnym wynikiem w ofercie.
    IF h = a AND NOT (p_market = 'FOOTBALL_1X2' OR v_reg) THEN RETURN; END IF;
    RETURN QUERY SELECT CASE WHEN h <> a AND (h > a) = (p_selection = 'home') THEN 'won' ELSE 'lost' END, NULL::text;
  ELSIF v_kind = 'btts' AND p_selection IN ('yes','no') THEN
    RETURN QUERY SELECT CASE WHEN (h > 0 AND a > 0) = (p_selection = 'yes') THEN 'won' ELSE 'lost' END, NULL::text;
  ELSIF p_line IS NOT NULL AND ((v_kind = 'handicap' AND p_selection IN ('home','away')) OR (v_kind = 'total' AND p_selection IN ('over','under'))) THEN
    d := CASE p_selection WHEN 'home' THEN h - a + p_line WHEN 'away' THEN a - h + p_line WHEN 'over' THEN h + a - p_line ELSE p_line - h - a END;
    RETURN QUERY SELECT CASE WHEN d > 0 THEN 'won' WHEN d < 0 THEN 'lost' ELSE 'void' END, CASE WHEN d = 0 THEN 'other' END;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app_private.auto_settle_match_tips(p_match uuid)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  t record; o record; last record; v_id uuid; v_count int := 0;
  c_reason constant text := 'Rozliczenie automatyczne z oficjalnego wyniku';
BEGIN
  FOR t IN
    SELECT p.id, p.market_key, p.selection_key, p.line_value, m.result AS res
    FROM public.published_tips p JOIN public.sport_matches m ON m.id = p.match_id
    WHERE p.match_id = p_match AND p.status IN ('published','settled') AND m.result IS NOT NULL
    FOR UPDATE OF p
  LOOP
    SELECT x.* INTO o FROM app_private.sport_tip_outcome(t.market_key, t.selection_key, t.line_value, t.res) x;
    CONTINUE WHEN NOT FOUND;
    SELECT s.revision, s.result, s.void_reason, s.source INTO last
      FROM public.published_tip_settlements s WHERE s.tip_id = t.id ORDER BY s.revision DESC LIMIT 1;
    IF FOUND THEN
      CONTINUE WHEN last.source NOT LIKE 'auto:%';
      CONTINUE WHEN last.result = o.result AND last.void_reason IS NOT DISTINCT FROM o.void_reason;
    END IF;
    INSERT INTO public.published_tip_settlements (tip_id, revision, result, official_result, source, reason, void_reason)
    VALUES (t.id, coalesce(last.revision, 0) + 1, o.result, t.res, left('auto:' || coalesce(t.res->>'source','wynik'), 80), c_reason, o.void_reason)
    RETURNING id INTO v_id;
    UPDATE public.published_tips SET status = 'settled', updated_at = now() WHERE id = t.id;
    INSERT INTO public.published_tip_audit (tip_id, actor_user_id, action, after_state, reason)
    VALUES (t.id, NULL, 'settled', jsonb_build_object('settlement_id', v_id, 'revision', coalesce(last.revision, 0) + 1, 'result', o.result, 'status', 'settled', 'auto', true), c_reason);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $function$;

CREATE OR REPLACE FUNCTION app_private.auto_settle_on_match_result()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  PERFORM app_private.auto_settle_match_tips(NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'auto_settle_failed match=% %', NEW.id, SQLERRM;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION app_private.sport_tip_outcome(text,text,numeric,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.auto_settle_match_tips(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.auto_settle_on_match_result() FROM PUBLIC;
DROP TRIGGER IF EXISTS sport_matches_auto_settle ON public.sport_matches;
CREATE TRIGGER sport_matches_auto_settle AFTER UPDATE OF result ON public.sport_matches
  FOR EACH ROW WHEN (NEW.result IS DISTINCT FROM OLD.result) EXECUTE FUNCTION app_private.auto_settle_on_match_result();

-- CS2: mecze i wyniki z PandaScore (zgoda PandaScore: właściciel, 23.12.2026). Historia pod model, bez publikowania.
CREATE TABLE IF NOT EXISTS public.cs2_matches (
  id bigint PRIMARY KEY, league text NOT NULL, tournament text NOT NULL, tier text, start_at timestamptz, best_of smallint,
  home_id bigint NOT NULL, away_id bigint NOT NULL CHECK (away_id <> home_id), home text NOT NULL, away text NOT NULL,
  status text NOT NULL, home_maps smallint, away_maps smallint, winner_id bigint, forfeit boolean NOT NULL DEFAULT false, fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cs2_matches_start ON public.cs2_matches (start_at);
ALTER TABLE public.cs2_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cs2_matches FROM PUBLIC;
GRANT SELECT ON public.cs2_matches TO predyktor_pipeline, predyktor_admin_api;
GRANT INSERT, UPDATE ON public.cs2_matches TO predyktor_pipeline;
DROP POLICY IF EXISTS readers ON public.cs2_matches;
CREATE POLICY readers ON public.cs2_matches FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
DROP POLICY IF EXISTS pipeline_write ON public.cs2_matches;
CREATE POLICY pipeline_write ON public.cs2_matches FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true);
