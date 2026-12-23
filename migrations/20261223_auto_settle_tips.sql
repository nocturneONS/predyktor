-- 23.12.2026: automatyczne rozliczanie opublikowanych typów (decyzja właściciela).
-- Gdy pipeline (lub admin) zapisze oficjalny wynik w tennis_events.metadata.result, trigger rozlicza typy tego meczu.
-- Zasady: krecz, walkower i odwołanie = zwrot (jak w kuponach). Wynik niepełny, sprzeczny lub nieobsługiwany rynek
-- = typ zostaje do ręcznego rozliczenia. Rozliczenie admina nigdy nie jest nadpisywane.
-- Uwaga: set_score_a/b bywa w kolejności źródła, nie meczu — używamy ich tylko bez strony; zwycięzcę potwierdza nazwisko.

CREATE OR REPLACE FUNCTION app_private.tip_name_overlap(p_a text, p_b text)
 RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
  WITH n AS (
    SELECT regexp_split_to_array(regexp_replace(translate(lower(coalesce(p_a,'')),
             'ąćęłńóśźżáàâãäåçčďéèêëěíìîïñňòôõöøřšşťúùûüůýžđğ','acelnoszzaaaaaaccdeeeeeiiiinnooooorsstuuuuuyzdg'), '[^a-z]+', ' ', 'g'), '\s+') AS a,
           regexp_split_to_array(regexp_replace(translate(lower(coalesce(p_b,'')),
             'ąćęłńóśźżáàâãäåçčďéèêëěíìîïñňòôõöøřšşťúùûüůýžđğ','acelnoszzaaaaaaccdeeeeeiiiinnooooorsstuuuuuyzdg'), '[^a-z]+', ' ', 'g'), '\s+') AS b
  )
  SELECT count(*)::int FROM (SELECT unnest(a) t FROM n INTERSECT SELECT unnest(b) FROM n) x WHERE length(t) >= 2;
$function$;

-- Zwraca (wynik, powód zwrotu); brak wiersza = nie da się pewnie rozliczyć.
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

CREATE OR REPLACE FUNCTION app_private.auto_settle_event_tips(p_event uuid)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  t record; o record; last record; v_id uuid; v_count int := 0;
  c_reason constant text := 'Rozliczenie automatyczne z oficjalnego wyniku';
BEGIN
  FOR t IN
    SELECT p.id, p.status, p.market_key, p.selection_key, p.line_value, e.metadata->'result' AS res,
           pa.display_name AS a, pb.display_name AS b
    FROM public.published_tips p
    JOIN public.tennis_events e ON e.id = p.event_id
    JOIN public.tennis_players pa ON pa.id = e.player_a_id
    JOIN public.tennis_players pb ON pb.id = e.player_b_id
    WHERE p.event_id = p_event AND p.status IN ('published','settled') AND jsonb_typeof(e.metadata->'result') = 'object'
    FOR UPDATE OF p
  LOOP
    SELECT x.* INTO o FROM app_private.tip_outcome(t.market_key, t.selection_key, t.line_value, t.res, t.a, t.b) x;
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

CREATE OR REPLACE FUNCTION app_private.auto_settle_on_result()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  PERFORM app_private.auto_settle_event_tips(NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Błąd rozliczenia nie może zatrzymać zapisu wyniku; typ zostaje do ręcznego rozliczenia.
  RAISE WARNING 'auto_settle_failed event=% %', NEW.id, SQLERRM;
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION app_private.tip_name_overlap(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.tip_outcome(text,text,numeric,jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.auto_settle_event_tips(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.auto_settle_on_result() FROM PUBLIC;

DROP TRIGGER IF EXISTS tennis_events_auto_settle_tips ON public.tennis_events;
CREATE TRIGGER tennis_events_auto_settle_tips AFTER UPDATE OF metadata ON public.tennis_events
  FOR EACH ROW WHEN (NEW.metadata->'result' IS DISTINCT FROM OLD.metadata->'result')
  EXECUTE FUNCTION app_private.auto_settle_on_result();
