-- Wycofanie 20261224_more_markets.sql. Kasuje tylko kursy nowych rodzajów (1. kwarta, zakład łączony); reszta zostaje.
CREATE OR REPLACE FUNCTION public.tennis_event_markets_set_canonical()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE v_provider text; v_count int; v_id text; v_family text; v_line_text text; BEGIN NEW.canonical_market_id := NULL; NEW.canonical_line := NULL; IF NEW.approved_market_kind IS NULL THEN RETURN NEW; END IF; SELECT provider INTO v_provider FROM public.tennis_event_provider_ids WHERE id = NEW.event_provider_id; IF v_provider IS NULL THEN RETURN NEW; END IF; WITH current_aliases AS ( SELECT DISTINCT ON (a.provider, COALESCE(a.source_market_type_id, ''), COALESCE(a.source_market_code, ''), a.source_market_name, COALESCE(a.source_market_kind, ''), a.source_specifier_signature) a.canonical_market_id, a.mapping_status FROM public.provider_market_aliases a WHERE a.provider = v_provider AND a.source_market_type_id IS NOT DISTINCT FROM NEW.market_type_id AND a.source_market_name = NEW.market_name AND a.source_market_kind IS NOT DISTINCT FROM NEW.market_kind AND a.source_specifier_signature = '{}'::jsonb ORDER BY a.provider, COALESCE(a.source_market_type_id, ''), COALESCE(a.source_market_code, ''), a.source_market_name, COALESCE(a.source_market_kind, ''), a.source_specifier_signature, a.mapping_version DESC, a.updated_at DESC, a.id DESC ) SELECT count(DISTINCT ca.canonical_market_id), min(ca.canonical_market_id), min(cm.market_family) INTO v_count, v_id, v_family FROM current_aliases ca JOIN public.canonical_markets cm ON cm.canonical_market_id = ca.canonical_market_id AND cm.status = 'approved' WHERE ca.mapping_status = 'approved'; IF v_count IS DISTINCT FROM 1 OR v_family IS DISTINCT FROM NEW.approved_market_kind THEN RETURN NEW; END IF; IF v_family IN ('total_games', 'total_sets') THEN v_line_text := replace(btrim(COALESCE(NEW.specifiers->>'line', '')), ',', '.'); IF v_line_text !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' OR v_line_text::numeric <= 0 THEN RETURN NEW; END IF; NEW.canonical_line := v_line_text::numeric; END IF; NEW.canonical_market_id := v_id; RETURN NEW; END $function$;

CREATE OR REPLACE FUNCTION public.tennis_event_outcomes_set_canonical()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE v_market text; v_line numeric; v_event_provider bigint; v_name text; v_num text; v_score text[]; v_label text; v_a uuid; v_b uuid; v_a_name text; v_b_name text; v_match_a boolean; v_match_b boolean; BEGIN NEW.canonical_selection_id := NULL; NEW.canonical_selection_value := NULL; NEW.canonical_line := NULL; NEW.canonical_subject_player_id := NULL; SELECT canonical_market_id, canonical_line, event_provider_id INTO v_market, v_line, v_event_provider FROM public.tennis_event_markets WHERE id = NEW.market_id; IF v_market IS NULL THEN RETURN NEW; END IF; v_name := lower(btrim(COALESCE(NEW.outcome_name, ''))); IF v_market IN ('TENNIS_MATCH_TOTAL_GAMES', 'TENNIS_MATCH_TOTAL_SETS') THEN IF v_line IS NULL THEN RETURN NEW; END IF; v_num := replace(substring(v_name from '([0-9]{1,3}(?:[.,][0-9]{1,2})?)'), ',', '.'); IF v_num IS NOT NULL AND v_num::numeric <> v_line THEN RETURN NEW; END IF; IF v_name ~ '^(powyżej|over)([^a-ząćęłńóśźż]|$)' THEN NEW.canonical_selection_id := 'OVER'; ELSIF v_name ~ '^(poniżej|under)([^a-ząćęłńóśźż]|$)' THEN NEW.canonical_selection_id := 'UNDER'; END IF; ELSIF v_market = 'TENNIS_MATCH_SET_SCORE' THEN v_score := regexp_match(v_name, '^([0-3])\s*[-:]\s*([0-3])$'); IF v_score IS NOT NULL AND v_score[1] <> v_score[2] THEN NEW.canonical_selection_id := 'EXACT_SCORE'; NEW.canonical_selection_value := v_score[1] || '-' || v_score[2]; END IF; ELSIF v_market = 'TENNIS_MATCH_WINNER' THEN v_label := NULLIF(btrim(NEW.raw_payload->>'longName'), ''); IF v_label IS NULL THEN v_label := regexp_replace(btrim(COALESCE(NEW.outcome_name, '')), '\s+wygra$', '', 'i'); END IF; IF v_label IS NULL OR v_label ~ '^\s*[0-9xX]*\s*$' THEN RETURN NEW; END IF; SELECT e.player_a_id, e.player_b_id, pa.display_name, pb.display_name INTO v_a, v_b, v_a_name, v_b_name FROM public.tennis_event_provider_ids ep JOIN public.tennis_events e ON e.id = ep.event_id LEFT JOIN public.tennis_players pa ON pa.id = e.player_a_id LEFT JOIN public.tennis_players pb ON pb.id = e.player_b_id WHERE ep.id = v_event_provider; IF v_a IS NULL OR v_b IS NULL OR v_a = v_b THEN RETURN NEW; END IF; v_match_a := public.canonical_label_matches_participant(v_label, v_a, v_a_name); v_match_b := public.canonical_label_matches_participant(v_label, v_b, v_b_name); IF v_match_a AND NOT v_match_b THEN NEW.canonical_selection_id := 'PARTICIPANT_A'; NEW.canonical_subject_player_id := v_a; ELSIF v_match_b AND NOT v_match_a THEN NEW.canonical_selection_id := 'PARTICIPANT_B'; NEW.canonical_subject_player_id := v_b; END IF; END IF; RETURN NEW; END $function$;

CREATE OR REPLACE FUNCTION app_private.tip_outcome(
  p_market text, p_selection text, p_line numeric, p_result jsonb, p_player_a text, p_player_b text)
 RETURNS TABLE(result text, void_reason text)
 LANGUAGE plpgsql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_type text := p_result->>'result_type';
  v_side text := p_result->>'winner_side';
  v_sa int; v_sb int; v_a int; v_b int;
  v_sets int := 0; v_games int := 0; v_top int := 0; v_value int; m text[];
BEGIN
  IF v_type IN ('retirement','walkover','cancelled') THEN
    RETURN QUERY SELECT 'void'::text, v_type; RETURN;
  END IF;
  IF v_type IS DISTINCT FROM 'regular' OR coalesce(p_result->>'source_status','final') NOT IN ('final','F') THEN RETURN; END IF;
  IF coalesce(p_result->>'set_score_a','') !~ '^\d$' OR coalesce(p_result->>'set_score_b','') !~ '^\d$' THEN RETURN; END IF;
  v_sa := (p_result->>'set_score_a')::int; v_sb := (p_result->>'set_score_b')::int;
  IF greatest(v_sa, v_sb) < 2 OR v_sa = v_sb THEN RETURN; END IF;

  IF p_market = 'TENNIS_MATCH_WINNER' THEN
    IF v_side NOT IN ('A','B') OR v_side IS NULL OR p_selection NOT IN ('player_a','player_b') THEN RETURN; END IF;
    v_a := app_private.tip_name_overlap(p_result->>'winner_name', p_player_a);
    v_b := app_private.tip_name_overlap(p_result->>'winner_name', p_player_b);
    IF v_a = v_b OR (v_a > v_b) <> (v_side = 'A') THEN RETURN; END IF;
    RETURN QUERY SELECT CASE WHEN (p_selection = 'player_a') = (v_side = 'A') THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
  END IF;

  IF p_market NOT IN ('TENNIS_MATCH_TOTAL_GAMES','TENNIS_MATCH_TOTAL_SETS')
     OR p_selection NOT IN ('over','under') OR p_line IS NULL THEN RETURN; END IF;
  FOR m IN SELECT regexp_matches(regexp_replace(coalesce(p_result->>'score_raw',''), '\([^)]*\)', ' ', 'g'), '(\d+)\s*[-:]\s*(\d+)', 'g') LOOP
    v_sets := v_sets + 1; v_games := v_games + m[1]::int + m[2]::int;
    v_top := greatest(v_top, m[1]::int, m[2]::int);
  END LOOP;
  IF v_sets <> v_sa + v_sb THEN RETURN; END IF;
  -- Set powyżej 7 gemów (super tie-break, błąd źródła): reguły liczenia gemów różnią się, decyduje admin.
  IF p_market = 'TENNIS_MATCH_TOTAL_GAMES' AND v_top > 7 THEN RETURN; END IF;
  v_value := CASE WHEN p_market = 'TENNIS_MATCH_TOTAL_GAMES' THEN v_games ELSE v_sets END;
  IF v_value = p_line THEN RETURN QUERY SELECT 'void'::text, 'other'::text; RETURN; END IF;
  RETURN QUERY SELECT CASE WHEN (p_selection = 'over') = (v_value > p_line) THEN 'won' ELSE 'lost' END, NULL::text;
END $function$;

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

DELETE FROM public.nba_odds WHERE pick NOT IN ('home','away','hcp_home','hcp_away','over','under');
ALTER TABLE public.nba_odds DROP CONSTRAINT IF EXISTS nba_odds_pick_check;
ALTER TABLE public.nba_odds ADD CONSTRAINT nba_odds_pick_check CHECK (pick IN ('home','away','hcp_home','hcp_away','over','under'));
ALTER TABLE public.nba_odds DROP CONSTRAINT IF EXISTS nba_odds_check;
ALTER TABLE public.nba_odds ADD CONSTRAINT nba_odds_check CHECK ((pick IN ('home','away')) = (line IS NULL));
ALTER TABLE public.us_results DROP COLUMN IF EXISTS q1h, DROP COLUMN IF EXISTS q1a;
UPDATE public.tennis_event_markets SET canonical_market_id = NULL WHERE canonical_market_id = 'TENNIS_MATCH_SET_HANDICAP';
DELETE FROM public.provider_market_aliases WHERE source_market_kind = '*';
DELETE FROM public.canonical_markets WHERE canonical_market_id = 'TENNIS_MATCH_SET_HANDICAP';
DROP FUNCTION IF EXISTS public.canonical_market_name(text);
DROP FUNCTION IF EXISTS public.tennis_provider_sides(jsonb);

-- Ponowne przeliczenie stron zapisanych już dokładnych wyników.
UPDATE public.tennis_event_outcomes o SET outcome_name = o.outcome_name FROM public.tennis_event_markets m WHERE m.id = o.market_id AND m.canonical_market_id = 'TENNIS_MATCH_SET_SCORE';
