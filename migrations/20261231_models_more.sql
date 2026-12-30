-- Silniki predykcji, ciąg dalszy (właściciel, 30.12.2026, 9:44): bez limitu jednego typu na mecz, zakłady na zawodników NFL, więcej rynków Formuły 1, statystyki Euroligi, NFL i Formuły 1.
-- Linie zawodników: ten sam zapis co w NBA. NHL na razie tylko zbieramy (nie ma jeszcze danych mecz po meczu).
DO $$
DECLARE l text; tab text; p text; r text;
BEGIN
  FOREACH l IN ARRAY ARRAY['nfl','nhl'] LOOP
    tab := l || '_player_lines';
    EXECUTE format('CREATE TABLE IF NOT EXISTS public.%I (provider text NOT NULL, provider_match_id text NOT NULL, open jsonb NOT NULL, current jsonb NOT NULL, open_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (provider, provider_match_id), FOREIGN KEY (provider, provider_match_id) REFERENCES public.%I ON DELETE CASCADE)', tab, l || '_matches');
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tab);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', tab);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', tab); EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', tab);
    FOREACH p IN ARRAY ARRAY['sts','betfan','efortuna','lvbet','superbet','betclic'] LOOP
      r := 'predyktor_' || p || '_ingest';
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO %I', tab, r); EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p || '_own', tab);
      EXECUTE format('CREATE POLICY %I ON public.%I TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', tab, r, p, p);
    END LOOP;
  END LOOP;
END $$;

-- Predykcje zawodników: szansa powyżej linii x0 + i * step (over[i]); między punktami liczymy po prostej. Forma: ostatnie mecze do szczegółów typu.
CREATE TABLE IF NOT EXISTS public.player_predictions (
  sport text NOT NULL CHECK (sport IN ('nfl','nhl')), model text NOT NULL, home text NOT NULL, away text NOT NULL, game_day date NOT NULL, start_at timestamptz NOT NULL,
  player text NOT NULL CHECK (length(player) BETWEEN 3 AND 80), stat text NOT NULL CHECK (stat ~ '^[a-z_]{1,12}$'), name text NOT NULL, team text NOT NULL, mean real NOT NULL, x0 real NOT NULL, step real NOT NULL CHECK (step > 0), over_p real[] NOT NULL,
  predicted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (sport, model, home, away, game_day, player, stat)
);
CREATE INDEX IF NOT EXISTS player_predictions_start ON public.player_predictions (start_at);
CREATE TABLE IF NOT EXISTS public.player_form (
  sport text NOT NULL CHECK (sport IN ('nfl','nhl')), key text NOT NULL CHECK (length(key) BETWEEN 3 AND 80), name text NOT NULL, team text NOT NULL, last_game date NOT NULL, stats jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (sport, key)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['player_predictions','player_form'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', t); EXECUTE format('GRANT INSERT, UPDATE ON public.%I TO predyktor_pipeline', t);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', t); EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', t);
    EXECUTE format('DROP POLICY IF EXISTS pipeline_write ON public.%I', t); EXECUTE format('CREATE POLICY pipeline_write ON public.%I FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

ALTER TABLE public.team_form DROP CONSTRAINT IF EXISTS team_form_sport_check;
ALTER TABLE public.team_form ADD CONSTRAINT team_form_sport_check CHECK (sport IN ('football','nhl','nfl','euroleague','f1'));
ALTER TABLE public.f1_odds DROP CONSTRAINT IF EXISTS f1_odds_market_check;
ALTER TABLE public.f1_odds ADD CONSTRAINT f1_odds_market_check CHECK (market IN ('winner','podium','top2','top4','top5','top6','top8','top10','car','pole','fastest_lap','duel','quali_duel','champion','team_champion'));
ALTER TABLE public.f1_predictions DROP CONSTRAINT IF EXISTS f1_predictions_market_check;
ALTER TABLE public.f1_predictions ADD CONSTRAINT f1_predictions_market_check CHECK (market IN ('podium','top2','top4','top5','top6','top8','top10','duel','quali_duel'));

-- Liczby zawodników z meczu: {"chase ja marr": {"rec_yds": 88, "rec": 7}}
ALTER TABLE public.us_results ADD COLUMN IF NOT EXISTS players jsonb CHECK (players IS NULL OR jsonb_typeof(players) = 'object');

-- Próba na żywo: każdy zakład meczu, który spełnił zasady. Zawodnik i statystyka raz, choć linia się zmienia.
ALTER TABLE app_private.model_trials ADD COLUMN IF NOT EXISTS line numeric;
ALTER TABLE app_private.model_trials DROP CONSTRAINT IF EXISTS model_trials_pkey;
ALTER TABLE app_private.model_trials ADD CONSTRAINT model_trials_pkey PRIMARY KEY (sport, match_key, market_key, selection_key);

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
  -- Zakłady na zawodników: liczby z meczu są w wyniku (players). Kogo tam nie ma, ten nie grał albo go nie rozpoznaliśmy: decyduje admin.
  IF p_market ~ '^(NFL|NHL)_PLAYER_[A-Z_]+$' THEN
    d := (p_result->'players'->split_part(p_selection, '|', 1)->>lower(substr(p_market, 12)))::numeric;
    IF d IS NULL OR p_line IS NULL OR split_part(p_selection, '|', 2) NOT IN ('over','under') THEN RETURN; END IF;
    RETURN QUERY SELECT CASE WHEN d = p_line THEN 'void' WHEN (d > p_line) = (split_part(p_selection, '|', 2) = 'over') THEN 'won' ELSE 'lost' END, CASE WHEN d = p_line THEN 'other' END; RETURN;
  END IF;
  -- Formuła 1: miejsce kierowcy albo zespołu; 0 = nie ukończył lub zdyskwalifikowany. Kto nie wystartował, tego w wyniku nie ma: decyduje admin.
  IF p_market LIKE 'F1\_%' THEN
    IF p_market IN ('F1_CAR','F1_POLE','F1_FASTEST_LAP') THEN
      IF p_result->>lower(substr(p_market, 4)) IS NULL THEN RETURN; END IF;
      RETURN QUERY SELECT CASE WHEN p_result->>lower(substr(p_market, 4)) = p_selection THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
    END IF;
    IF p_market = 'F1_QUALI_DUEL' THEN
      h := (p_result->'quali'->>split_part(p_selection, '>', 1))::int; a := (p_result->'quali'->>split_part(p_selection, '>', 2))::int;
      IF h IS NULL OR a IS NULL OR h = a THEN RETURN; END IF;
      RETURN QUERY SELECT CASE WHEN h < a THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
    END IF;
    h := (p_result->'order'->>split_part(p_selection, '>', 1))::int;
    IF h IS NULL THEN RETURN; END IF;
    IF p_market = 'F1_DUEL' THEN
      a := (p_result->'order'->>split_part(p_selection, '>', 2))::int;
      IF a IS NULL OR h = a THEN RETURN; END IF;  -- obaj odpadli: zasady firm się różnią
      RETURN QUERY SELECT CASE WHEN a = 0 OR (h > 0 AND h < a) THEN 'won' ELSE 'lost' END, NULL::text; RETURN;
    END IF;
    a := CASE p_market WHEN 'F1_WINNER' THEN 1 WHEN 'F1_CHAMPION' THEN 1 WHEN 'F1_TEAM_CHAMPION' THEN 1 WHEN 'F1_PODIUM' THEN 3 ELSE substring(p_market FROM '^F1_TOP([2-9]|1[0-9])$')::int END;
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
    WHEN 'FOOTBALL_1X2' THEN 'winner' WHEN 'NBA_WINNER' THEN 'winner' WHEN 'NHL_WINNER' THEN 'winner' WHEN 'NBA_Q1_WINNER' THEN 'winner' WHEN 'CS2_WINNER' THEN 'winner' WHEN 'NFL_WINNER' THEN 'winner' WHEN 'EUROLEAGUE_WINNER' THEN 'winner'
    WHEN 'NBA_HANDICAP' THEN 'handicap' WHEN 'NHL_HANDICAP' THEN 'handicap' WHEN 'NBA_Q1_HANDICAP' THEN 'handicap' WHEN 'CS2_HANDICAP_MAPS' THEN 'handicap' WHEN 'NFL_HANDICAP' THEN 'handicap' WHEN 'EUROLEAGUE_HANDICAP' THEN 'handicap'
    WHEN 'FOOTBALL_TOTAL_GOALS' THEN 'total' WHEN 'NBA_TOTAL_POINTS' THEN 'total' WHEN 'NHL_TOTAL_GOALS' THEN 'total' WHEN 'NBA_Q1_TOTAL' THEN 'total' WHEN 'CS2_TOTAL_MAPS' THEN 'total' WHEN 'NFL_TOTAL_POINTS' THEN 'total' WHEN 'EUROLEAGUE_TOTAL_POINTS' THEN 'total'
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

CREATE OR REPLACE FUNCTION app_private.us_result(p_sport text, p_home text, p_away text, p_start timestamptz) RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
  SELECT jsonb_build_object('status', 'final', 'home', u.hs, 'away', u."as", 'home60', u.h60, 'away60', u.a60, 'home_q1', u.q1h, 'away_q1', u.q1a, 'players', u.players) FROM public.us_results u
  WHERE u.league = p_sport AND u.home = p_home AND u.away = p_away AND u.start_at BETWEEN p_start - interval '12 hours' AND p_start + interval '12 hours' ORDER BY abs(extract(epoch FROM u.start_at - p_start)) LIMIT 1
$function$;
REVOKE ALL ON FUNCTION app_private.us_result(text, text, text, timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_private.settle_model_trials() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE n integer;
BEGIN
  WITH r AS (
    SELECT t.sport, t.match_key, t.market_key, t.selection_key, t.line, CASE t.sport
      WHEN 'cs2' THEN (SELECT CASE WHEN m.status = 'canceled' THEN jsonb_build_object('status', 'cancelled') WHEN m.status <> 'finished' THEN NULL WHEN m.forfeit THEN jsonb_build_object('status', 'walkover')
          -- Kolejność drużyn mogła się od zapisu zmienić.
          WHEN m.home_id::text = t.home_key AND m.away_id::text = t.away_key THEN jsonb_build_object('status', 'final', 'home', m.home_maps, 'away', m.away_maps)
          WHEN m.home_id::text = t.away_key AND m.away_id::text = t.home_key THEN jsonb_build_object('status', 'final', 'home', m.away_maps, 'away', m.home_maps) END
        FROM public.cs2_matches m WHERE m.id::text = t.match_key)
      WHEN 'f1' THEN (SELECT jsonb_build_object('status', 'final') || f.result FROM public.f1_races f WHERE f.season || '|' || f.race = t.match_key AND f.result IS NOT NULL)
      ELSE app_private.us_result(t.sport, t.home_key, t.away_key, t.start_at) END AS res
    FROM app_private.model_trials t WHERE t.result IS NULL AND t.start_at < now()
  )
  UPDATE app_private.model_trials t SET result = o.result, settled_at = now()
  FROM r CROSS JOIN LATERAL app_private.sport_tip_outcome(r.market_key, r.selection_key, r.line, r.res) o
  WHERE t.sport = r.sport AND t.match_key = r.match_key AND t.market_key = r.market_key AND t.selection_key = r.selection_key AND r.res IS NOT NULL AND o.result IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION app_private.settle_rule_proposals() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE n integer;
BEGIN
  WITH r AS (
    SELECT p.id, p.market_key, p.selection_key, p.line, CASE
      WHEN p.sport = 'football' THEN (SELECT jsonb_build_object('status', 'final', 'home', f.hg, 'away', f.ag) FROM public.football_results f
          WHERE f.league = split_part(p.match_key, '|', 1) AND f.home = split_part(p.match_key, '|', 2) AND f.away = split_part(p.match_key, '|', 3) AND abs(f.match_date - p.start_at::date) <= 1 LIMIT 1)
      WHEN p.sport = 'cs2' THEN (SELECT CASE WHEN m.status = 'canceled' THEN jsonb_build_object('status', 'cancelled') WHEN m.status <> 'finished' THEN NULL WHEN m.forfeit THEN jsonb_build_object('status', 'walkover')
          WHEN m.home = p.home AND m.away = p.away THEN jsonb_build_object('status', 'final', 'home', m.home_maps, 'away', m.away_maps)
          WHEN m.home = p.away AND m.away = p.home THEN jsonb_build_object('status', 'final', 'home', m.away_maps, 'away', m.home_maps) END
        FROM public.cs2_matches m WHERE m.id::text = p.match_key)
      WHEN p.sport = 'f1' THEN (SELECT jsonb_build_object('status', 'final') || f.result FROM public.f1_races f WHERE f.season || '|' || f.race = p.match_key AND f.result IS NOT NULL)
      WHEN p.sport IN ('nba','nhl','nfl','euroleague') THEN app_private.us_result(p.sport, split_part(p.match_key, '|', 1), split_part(p.match_key, '|', 2), p.start_at) END AS res
    FROM app_private.rule_proposals p WHERE p.result IS NULL AND p.start_at < now() AND p.start_at > now() - interval '30 days' AND p.sport <> 'tennis' AND p.market_key <> 'NBA_PLAYER_POINTS'
  ), done AS (SELECT r.id, o.result FROM r CROSS JOIN LATERAL app_private.sport_tip_outcome(r.market_key, r.selection_key, r.line, r.res) o WHERE r.res IS NOT NULL AND o.result IS NOT NULL)
  UPDATE app_private.rule_proposals p SET result = d.result, settled_at = now() FROM done d WHERE p.id = d.id;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $function$;
