-- 29.12.2026 (właściciel, 20:15): NFL i Formuła 1 we wspólnej partii kursów i w automatycznym rozliczaniu. Nowe tabele; w istniejących tylko szersze listy dozwolonych wartości.
CREATE TABLE IF NOT EXISTS public.nfl_matches (
  provider text NOT NULL, provider_match_id text NOT NULL, start_at timestamptz NOT NULL,
  home text NOT NULL CHECK (home ~ '^[A-Z]{2,3}$'), away text NOT NULL CHECK (away ~ '^[A-Z]{2,3}$' AND away <> home),
  first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_match_id)
);
CREATE INDEX IF NOT EXISTS nfl_matches_start ON public.nfl_matches (start_at);
CREATE TABLE IF NOT EXISTS public.nfl_odds (
  provider text NOT NULL, provider_match_id text NOT NULL,
  pick text NOT NULL CHECK (pick IN ('home','away','hcp_home','hcp_away','over','under')),
  line numeric(5,1), price numeric(8,3) NOT NULL CHECK (price > 1), active boolean NOT NULL DEFAULT true,
  open_line numeric(5,1), open_price numeric(8,3) NOT NULL, open_at timestamptz NOT NULL, changed_at timestamptz NOT NULL, checked_at timestamptz NOT NULL,
  PRIMARY KEY (provider, provider_match_id, pick), CHECK ((pick IN ('home','away')) = (line IS NULL)),
  FOREIGN KEY (provider, provider_match_id) REFERENCES public.nfl_matches ON DELETE CASCADE
);

-- p_reads: [{match:{id,start,home_code,away_code}, prices:[{pick,line|null,price}]}]. Prawa wywołującego (RLS).
CREATE OR REPLACE FUNCTION public.nfl_save_odds(p_provider text, p_reads jsonb)
 RETURNS TABLE(matches int, prices int, changed int)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'pg_catalog'
AS $function$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.nfl_matches AS m (provider, provider_match_id, start_at, home, away, first_seen, last_seen)
  SELECT p_provider, r->'match'->>'id', (r->'match'->>'start')::timestamptz, r->'match'->>'home_code', r->'match'->>'away_code', t, t
  FROM jsonb_array_elements(p_reads) r
  ON CONFLICT (provider, provider_match_id) DO UPDATE SET start_at = excluded.start_at, home = excluded.home, away = excluded.away, last_seen = excluded.last_seen;
  GET DIAGNOSTICS matches = ROW_COUNT;

  SELECT count(*) INTO changed FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  LEFT JOIN public.nfl_odds o ON o.provider = p_provider AND o.provider_match_id = r->'match'->>'id' AND o.pick = x->>'pick'
  WHERE o.price IS DISTINCT FROM (x->>'price')::numeric(8,3) OR o.line IS DISTINCT FROM (x->>'line')::numeric(5,1);

  INSERT INTO public.nfl_odds AS o (provider, provider_match_id, pick, line, price, active, open_line, open_price, open_at, changed_at, checked_at)
  SELECT p_provider, r->'match'->>'id', x->>'pick', (x->>'line')::numeric, (x->>'price')::numeric, true, (x->>'line')::numeric, (x->>'price')::numeric, t, t, t
  FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  ON CONFLICT (provider, provider_match_id, pick) DO UPDATE SET active = true, checked_at = excluded.checked_at,
    changed_at = CASE WHEN o.price <> excluded.price OR o.line IS DISTINCT FROM excluded.line THEN excluded.changed_at ELSE o.changed_at END,
    price = excluded.price, line = excluded.line;
  GET DIAGNOSTICS prices = ROW_COUNT;

  UPDATE public.nfl_odds o SET active = false, checked_at = t
  WHERE o.provider = p_provider AND o.checked_at < t AND o.provider_match_id IN (SELECT r->'match'->>'id' FROM jsonb_array_elements(p_reads) r);
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.nfl_save_odds(text, jsonb) FROM PUBLIC;

DO $$
DECLARE p text; tab text; r text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['nfl_matches','nfl_odds'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tab);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', tab);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', tab);
    EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', tab);
  END LOOP;
  -- Każdy bukmacher zapisuje wyłącznie własne wiersze.
  FOREACH p IN ARRAY ARRAY['sts','betfan','efortuna','lvbet','superbet','betclic'] LOOP
    r := 'predyktor_' || p || '_ingest';
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.nfl_matches, public.nfl_odds TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.nfl_save_odds(text, jsonb) TO %I', r);
    FOREACH tab IN ARRAY ARRAY['nfl_matches','nfl_odds'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p || '_own', tab);
      EXECUTE format('CREATE POLICY %I ON public.%I TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', tab, r, p, p);
    END LOOP;
  END LOOP;
END $$;

-- Formuła 1: kalendarz i wyniki (F1DB, CC BY 4.0) oraz kursy. Wydarzenie nie ma dwóch stron, tylko listę kierowców albo zespołów.
CREATE TABLE IF NOT EXISTS public.f1_races (
  season smallint NOT NULL, race text NOT NULL CHECK (race ~ '^[a-z-]{3,40}$'), round smallint NOT NULL, start_at timestamptz NOT NULL,
  -- {"order":{"max-verstappen":1,"lance-stroll":0},"car":"red-bull","pole":"…","fastest_lap":"…"}; 0 = nie ukończył
  result jsonb CHECK (result IS NULL OR jsonb_typeof(result) = 'object'), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season, race)
);
CREATE TABLE IF NOT EXISTS public.f1_events (
  provider text NOT NULL, provider_match_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('race','season')), name text NOT NULL, start_at timestamptz NOT NULL,
  first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (provider, provider_match_id)
);
CREATE INDEX IF NOT EXISTS f1_events_start ON public.f1_events (start_at);
CREATE TABLE IF NOT EXISTS public.f1_odds (
  provider text NOT NULL, provider_match_id text NOT NULL,
  market text NOT NULL CHECK (market IN ('winner','podium','top6','top10','car','pole','fastest_lap','duel','champion','team_champion')),
  runner text NOT NULL CHECK (runner ~ '^[a-z-]{3,40}(>[a-z-]{3,40})?$'), price numeric(8,3) NOT NULL CHECK (price > 1), active boolean NOT NULL DEFAULT true,
  open_price numeric(8,3) NOT NULL, open_at timestamptz NOT NULL, changed_at timestamptz NOT NULL, checked_at timestamptz NOT NULL,
  PRIMARY KEY (provider, provider_match_id, market, runner), FOREIGN KEY (provider, provider_match_id) REFERENCES public.f1_events ON DELETE CASCADE
);
-- p_reads: [{match:{id,start,kind,name}, prices:[{market,runner,price}]}]. Prawa wywołującego (RLS).
CREATE OR REPLACE FUNCTION public.f1_save_odds(p_provider text, p_reads jsonb)
 RETURNS TABLE(matches int, prices int, changed int)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'pg_catalog'
AS $function$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.f1_events AS m (provider, provider_match_id, kind, name, start_at, first_seen, last_seen)
  SELECT p_provider, r->'match'->>'id', r->'match'->>'kind', r->'match'->>'name', (r->'match'->>'start')::timestamptz, t, t FROM jsonb_array_elements(p_reads) r
  ON CONFLICT (provider, provider_match_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, start_at = excluded.start_at, last_seen = excluded.last_seen;
  GET DIAGNOSTICS matches = ROW_COUNT;
  SELECT count(*) INTO changed FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  LEFT JOIN public.f1_odds o ON o.provider = p_provider AND o.provider_match_id = r->'match'->>'id' AND o.market = x->>'market' AND o.runner = x->>'runner'
  WHERE o.price IS DISTINCT FROM (x->>'price')::numeric(8,3);
  INSERT INTO public.f1_odds AS o (provider, provider_match_id, market, runner, price, active, open_price, open_at, changed_at, checked_at)
  SELECT p_provider, r->'match'->>'id', x->>'market', x->>'runner', (x->>'price')::numeric, true, (x->>'price')::numeric, t, t, t
  FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  ON CONFLICT (provider, provider_match_id, market, runner) DO UPDATE SET active = true, checked_at = excluded.checked_at,
    changed_at = CASE WHEN o.price <> excluded.price THEN excluded.changed_at ELSE o.changed_at END, price = excluded.price;
  GET DIAGNOSTICS prices = ROW_COUNT;
  UPDATE public.f1_odds o SET active = false, checked_at = t
  WHERE o.provider = p_provider AND o.checked_at < t AND o.active AND o.provider_match_id IN (SELECT r->'match'->>'id' FROM jsonb_array_elements(p_reads) r);
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.f1_save_odds(text, jsonb) FROM PUBLIC;
DO $$
DECLARE p text; tab text; r text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['f1_races','f1_events','f1_odds'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tab);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', tab);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', tab);
    EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', tab);
  END LOOP;
  GRANT INSERT, UPDATE ON public.f1_races TO predyktor_pipeline;
  DROP POLICY IF EXISTS pipeline_write ON public.f1_races;
  CREATE POLICY pipeline_write ON public.f1_races FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true);
  FOREACH p IN ARRAY ARRAY['sts','betfan','efortuna','lvbet','superbet','betclic'] LOOP
    r := 'predyktor_' || p || '_ingest';
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.f1_events, public.f1_odds TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.f1_save_odds(text, jsonb) TO %I', r);
    FOREACH tab IN ARRAY ARRAY['f1_events','f1_odds'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p || '_own', tab);
      EXECUTE format('CREATE POLICY %I ON public.%I TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', tab, r, p, p);
    END LOOP;
  END LOOP;
END $$;

-- Wyniki i typy: nowe dyscypliny w istniejących tabelach. W NFL mecz może skończyć się remisem, a skrót drużyny ma dwie albo trzy litery.
ALTER TABLE public.us_results DROP CONSTRAINT IF EXISTS us_results_league_check, DROP CONSTRAINT IF EXISTS us_results_home_check, DROP CONSTRAINT IF EXISTS us_results_check, DROP CONSTRAINT IF EXISTS us_results_check1;
ALTER TABLE public.us_results ADD CONSTRAINT us_results_league_check CHECK (league IN ('nba','nhl','nfl')), ADD CONSTRAINT us_results_home_check CHECK (home ~ '^[A-Z]{2,3}$'),
  ADD CONSTRAINT us_results_check CHECK (away ~ '^[A-Z]{2,3}$' AND away <> home), ADD CONSTRAINT us_results_check1 CHECK ("as" >= 0 AND ("as" <> hs OR league = 'nfl'));
ALTER TABLE public.sport_matches DROP CONSTRAINT IF EXISTS sport_matches_sport_check;
ALTER TABLE public.sport_matches ADD CONSTRAINT sport_matches_sport_check CHECK (sport IN ('football','nba','nhl','cs2','nfl','f1'));
ALTER TABLE app_private.rule_proposals DROP CONSTRAINT IF EXISTS rule_proposals_sport_check;
ALTER TABLE app_private.rule_proposals ADD CONSTRAINT rule_proposals_sport_check CHECK (sport IN ('tennis','football','nba','nhl','cs2','nfl','f1'));

CREATE OR REPLACE FUNCTION app_private.sport_tip_outcome(p_market text, p_selection text, p_line numeric, p_result jsonb)
 RETURNS TABLE(result text, void_reason text)
 LANGUAGE plpgsql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_status text := p_result->>'status'; v_reg boolean := p_market LIKE '%\_60'; v_q1 boolean := p_market LIKE 'NBA\_Q1\_%'; v_kind text;
  h int; a int; d numeric;
BEGIN
  IF v_status IN ('cancelled','walkover') THEN RETURN QUERY SELECT 'void'::text, v_status; RETURN; END IF;
  IF v_status IS DISTINCT FROM 'final' THEN RETURN; END IF;
  -- Formuła 1: miejsce kierowcy albo zespołu; 0 = nie ukończył lub zdyskwalifikowany. Kto nie wystartował, tego w wyniku nie ma: decyduje admin.
  IF p_market LIKE 'F1\_%' THEN
    IF p_market IN ('F1_CAR','F1_POLE','F1_FASTEST_LAP') THEN
      IF p_result->>lower(substr(p_market, 4)) IS NULL THEN RETURN; END IF;
      RETURN QUERY SELECT CASE WHEN p_result->>lower(substr(p_market, 4)) = p_selection THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
    END IF;
    h := (p_result->'order'->>split_part(p_selection, '>', 1))::int;
    IF h IS NULL THEN RETURN; END IF;
    IF p_market = 'F1_DUEL' THEN
      a := (p_result->'order'->>split_part(p_selection, '>', 2))::int;
      IF a IS NULL OR h = a THEN RETURN; END IF;  -- obaj odpadli: zasady firm się różnią
      RETURN QUERY SELECT CASE WHEN a = 0 OR (h > 0 AND h < a) THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
    END IF;
    a := CASE p_market WHEN 'F1_WINNER' THEN 1 WHEN 'F1_CHAMPION' THEN 1 WHEN 'F1_TEAM_CHAMPION' THEN 1 WHEN 'F1_PODIUM' THEN 3 WHEN 'F1_TOP6' THEN 6 WHEN 'F1_TOP10' THEN 10 END;
    IF a IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT CASE WHEN h BETWEEN 1 AND a THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
  END IF;
  h := (p_result->>CASE WHEN v_reg THEN 'home60' WHEN v_q1 THEN 'home_q1' ELSE 'home' END)::int;
  a := (p_result->>CASE WHEN v_reg THEN 'away60' WHEN v_q1 THEN 'away_q1' ELSE 'away' END)::int;
  IF h IS NULL OR a IS NULL THEN RETURN; END IF;
  -- Zwycięzca meczu razem z sumą punktów: oba warunki naraz; suma równa linii = zwrot.
  IF p_market = 'NBA_WINNER_TOTAL' THEN
    IF p_selection !~ '^(home|away)_(over|under)$' OR p_line IS NULL OR h = a THEN RETURN; END IF;
    IF h + a = p_line THEN RETURN QUERY SELECT 'void'::text, 'other'::text; RETURN; END IF;
    RETURN QUERY SELECT CASE WHEN (h > a) = (p_selection LIKE 'home%') AND (h + a > p_line) = (p_selection LIKE '%over') THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
  END IF;
  v_kind := CASE regexp_replace(p_market, '_60$', '')
    WHEN 'FOOTBALL_1X2' THEN 'winner' WHEN 'NBA_WINNER' THEN 'winner' WHEN 'NHL_WINNER' THEN 'winner' WHEN 'NBA_Q1_WINNER' THEN 'winner' WHEN 'CS2_WINNER' THEN 'winner' WHEN 'NFL_WINNER' THEN 'winner'
    WHEN 'NBA_HANDICAP' THEN 'handicap' WHEN 'NHL_HANDICAP' THEN 'handicap' WHEN 'NBA_Q1_HANDICAP' THEN 'handicap' WHEN 'CS2_HANDICAP_MAPS' THEN 'handicap' WHEN 'NFL_HANDICAP' THEN 'handicap'
    WHEN 'FOOTBALL_TOTAL_GOALS' THEN 'total' WHEN 'NBA_TOTAL_POINTS' THEN 'total' WHEN 'NHL_TOTAL_GOALS' THEN 'total' WHEN 'NBA_Q1_TOTAL' THEN 'total' WHEN 'CS2_TOTAL_MAPS' THEN 'total' WHEN 'NFL_TOTAL_POINTS' THEN 'total'
    WHEN 'FOOTBALL_BTTS' THEN 'btts' END;
  IF v_kind = 'winner' AND p_selection IN ('home','away') THEN
    -- Remis przegrywa typ tylko tam, gdzie remis był osobnym wynikiem w ofercie.
    IF h = a AND NOT (p_market = 'FOOTBALL_1X2' OR v_reg OR v_q1) THEN RETURN; END IF;
    RETURN QUERY SELECT CASE WHEN h <> a AND (h > a) = (p_selection = 'home') THEN 'won' ELSE 'lost' END, NULL::text;
  ELSIF v_kind = 'btts' AND p_selection IN ('yes','no') THEN
    RETURN QUERY SELECT CASE WHEN (h > 0 AND a > 0) = (p_selection = 'yes') THEN 'won' ELSE 'lost' END, NULL::text;
  ELSIF p_line IS NOT NULL AND ((v_kind = 'handicap' AND p_selection IN ('home','away')) OR (v_kind = 'total' AND p_selection IN ('over','under'))) THEN
    d := CASE p_selection WHEN 'home' THEN h - a + p_line WHEN 'away' THEN a - h + p_line WHEN 'over' THEN h + a - p_line ELSE p_line - h - a END;
    RETURN QUERY SELECT CASE WHEN d > 0 THEN 'won' WHEN d < 0 THEN 'lost' ELSE 'void' END, CASE WHEN d = 0 THEN 'other' END;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app_private.odds_vote_match(p_section text, p_start timestamptz, s jsonb)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE v_sport text := s->>'sport'; v_ev text := s->>'event_id'; v_key text; v_league text; v_lg text; v_hk text; v_ak text; v_refs jsonb := '[]'; v_provider text; v_ref text; v_id uuid;
BEGIN
  IF v_sport IS NULL OR v_sport NOT IN ('football','nba','nhl','cs2','nfl','f1') OR v_ev IS NULL THEN RETURN NULL; END IF;
  IF v_sport = 'cs2' THEN
    IF v_ev !~ '^cs2:\d{1,18}$' THEN RETURN NULL; END IF;
    SELECT m.id::text, left(concat_ws(' · ', nullif(m.league,''), nullif(m.tournament,'')), 160), m.home_id::text, m.away_id::text INTO v_key, v_league, v_hk, v_ak FROM public.cs2_matches m WHERE m.id = split_part(v_ev, ':', 2)::bigint;
    v_refs := jsonb_build_array(jsonb_build_object('provider', 'pandascore', 'id', v_key));
  ELSIF v_sport = 'f1' THEN
    IF v_ev !~ '^f1:\d{4}\|[a-z-]{3,40}$' THEN RETURN NULL; END IF;  -- „f1:2027|bahrain”
    v_key := substr(v_ev, 4); v_ak := split_part(v_key, '|', 1); v_hk := split_part(v_key, '|', 2); v_league := 'Formuła 1';
  ELSIF p_section = 'late' THEN
    -- „football:E1|Burnley|Lincoln|2026-12-29”, „nba:DEN|IND|2026-12-28”
    v_key := substr(v_ev, length(v_sport) + 2);
    IF v_sport = 'football' THEN v_lg := split_part(v_key, '|', 1); v_hk := split_part(v_key, '|', 2); v_ak := split_part(v_key, '|', 3);
    ELSE v_hk := split_part(v_key, '|', 1); v_ak := split_part(v_key, '|', 2); END IF;
  ELSIF v_sport = 'football' THEN
    SELECT m.league, p.home_team, p.away_team, m.provider, m.provider_match_id INTO v_lg, v_hk, v_ak, v_provider, v_ref
    FROM public.football_matches m JOIN public.football_predictions p USING (provider, provider_match_id)
    WHERE m.provider_match_id = v_ev AND m.home = s->>'home' AND m.away = s->>'away' ORDER BY (m.provider = 'superbet') DESC, p.predicted_at DESC LIMIT 1;
    v_key := concat_ws('|', v_lg, v_hk, v_ak, to_char(p_start AT TIME ZONE 'UTC', 'YYYY-MM-DD'));
  ELSE
    v_provider := split_part(v_ev, ':', 2); v_ref := substr(v_ev, length(v_sport) + length(v_provider) + 3);  -- numer meczu może mieć w sobie dwukropek
    IF v_sport = 'nba' THEN SELECT m.home, m.away INTO v_hk, v_ak FROM public.nba_matches m WHERE m.provider = v_provider AND m.provider_match_id = v_ref;
    ELSIF v_sport = 'nfl' THEN SELECT m.home, m.away INTO v_hk, v_ak FROM public.nfl_matches m WHERE m.provider = v_provider AND m.provider_match_id = v_ref;
    ELSE SELECT m.home, m.away INTO v_hk, v_ak FROM public.nhl_matches m WHERE m.provider = v_provider AND m.provider_match_id = v_ref; END IF;
    v_key := concat_ws('|', v_hk, v_ak, to_char((p_start - interval '10 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD'));
  END IF;
  IF coalesce(v_hk, '') = '' OR coalesce(v_ak, '') = '' OR v_hk = v_ak OR v_key IS NULL THEN RETURN NULL; END IF;
  IF v_ref IS NOT NULL THEN v_refs := jsonb_build_array(jsonb_build_object('provider', v_provider, 'id', v_ref)); END IF;
  v_league := coalesce(v_league, CASE v_lg WHEN 'E0' THEN 'Premier League' WHEN 'E1' THEN 'Championship' WHEN 'SC0' THEN 'Scottish Premiership' WHEN 'D1' THEN 'Bundesliga' WHEN 'I1' THEN 'Serie A' WHEN 'SP1' THEN 'La Liga'
    WHEN 'F1' THEN 'Ligue 1' WHEN 'N1' THEN 'Eredivisie' WHEN 'B1' THEN 'Jupiler Pro League' WHEN 'P1' THEN 'Liga Portugal' WHEN 'T1' THEN 'Süper Lig' WHEN 'G1' THEN 'Super League (Grecja)' ELSE v_lg END, upper(v_sport));
  INSERT INTO public.sport_matches (sport, match_key, league, home, away, home_key, away_key, start_at, refs)
  VALUES (v_sport, v_key, v_league, s->>'home', coalesce(s->>'away', ''), v_hk, v_ak, p_start, v_refs) ON CONFLICT (sport, match_key) DO NOTHING;
  SELECT m.id INTO v_id FROM public.sport_matches m WHERE m.sport = v_sport AND m.match_key = v_key;
  RETURN v_id;
END $function$;

CREATE OR REPLACE FUNCTION app_private.odds_vote_result(p_item text, p_section text, s jsonb, p_match uuid)
 RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE v_sport text := s->>'sport'; v_market text := s->>'market'; v_pick text := s->>'selection'; v_line numeric := (s->>'line')::numeric; v_res jsonb; v_a text; v_b text; v_out text;
BEGIN
  IF p_section = 'late' THEN
    v_pick := regexp_replace(substr(p_item, length(concat_ws(':', 'late|' || v_sport, s->>'event_id', v_market)) + 2), ':[^:]*$', '');
  END IF;
  v_market := CASE WHEN v_market = 'winner' THEN CASE v_sport WHEN 'football' THEN 'FOOTBALL_1X2' WHEN 'tennis' THEN 'TENNIS_MATCH_WINNER' ELSE upper(v_sport) || '_WINNER' END
    WHEN v_market = 'FOOTBALL_WINNER' THEN 'FOOTBALL_1X2' WHEN v_market IN ('goals','FOOTBALL_GOALS') THEN 'FOOTBALL_TOTAL_GOALS' WHEN v_market = 'btts' THEN 'FOOTBALL_BTTS'
    WHEN v_market = 'NBA_TOTAL' THEN 'NBA_TOTAL_POINTS' WHEN v_market = 'NFL_TOTAL' THEN 'NFL_TOTAL_POINTS' WHEN v_market = 'NHL_TOTAL' THEN 'NHL_TOTAL_GOALS' WHEN v_market = 'NHL_TOTAL60' THEN 'NHL_TOTAL_GOALS_60' WHEN v_market = 'NHL_REGULATION' THEN 'NHL_WINNER_60' ELSE v_market END;
  IF v_sport = 'tennis' THEN
    IF coalesce(s->>'event_id', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
    SELECT e.metadata->'result', pa.display_name, pb.display_name INTO v_res, v_a, v_b FROM public.tennis_events e JOIN public.tennis_players pa ON pa.id = e.player_a_id JOIN public.tennis_players pb ON pb.id = e.player_b_id WHERE e.id = (s->>'event_id')::uuid;
    IF jsonb_typeof(v_res) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
    SELECT x.result INTO v_out FROM app_private.tip_outcome(v_market, v_pick, v_line, v_res, v_a, v_b) x;
  ELSE
    SELECT m.result INTO v_res FROM public.sport_matches m WHERE m.id = p_match;
    IF v_res IS NULL THEN RETURN NULL; END IF;
    v_pick := regexp_replace(v_pick, '^(hcp_|btts_)|(25|60)$', '', 'g');
    IF v_market = 'FOOTBALL_TOTAL_GOALS' THEN v_line := coalesce(v_line, 2.5); END IF;
    SELECT x.result INTO v_out FROM app_private.sport_tip_outcome(v_market, v_pick, v_line, v_res) x;
  END IF;
  RETURN v_out;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'odds_vote_result_failed item=% %', p_item, SQLERRM; RETURN NULL;
END $function$;
