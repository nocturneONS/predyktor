-- „Moje statystyki” (właściciel, 28.12.2026, 12:05): liczą się wszystkie kciuki, także z Market Edge, Value Bets i Dropping odds.
-- Mecz z kciukiem dostaje wiersz w sport_matches (jak mecz z typem), więc wynik wpisują mu te same codzienne zadania. Tenis bierze wynik z tennis_events.
BEGIN;
ALTER TABLE app_private.odds_votes ADD COLUMN IF NOT EXISTS match_id uuid REFERENCES public.sport_matches(id) ON DELETE SET NULL;

-- Wiersz meczu dla głosu. Klucz meczu taki sam jak w ofercie (sport-tips.ts), żeby późniejszy typ na ten mecz trafił w ten sam wiersz.
CREATE OR REPLACE FUNCTION app_private.odds_vote_match(p_section text, p_start timestamptz, s jsonb)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE v_sport text := s->>'sport'; v_ev text := s->>'event_id'; v_key text; v_league text; v_lg text; v_hk text; v_ak text; v_refs jsonb := '[]'; v_provider text; v_ref text; v_id uuid;
BEGIN
  IF v_sport IS NULL OR v_sport NOT IN ('football','nba','nhl','cs2') OR v_ev IS NULL THEN RETURN NULL; END IF;
  IF v_sport = 'cs2' THEN
    IF v_ev !~ '^cs2:\d{1,18}$' THEN RETURN NULL; END IF;
    SELECT m.id::text, left(concat_ws(' · ', nullif(m.league,''), nullif(m.tournament,'')), 160), m.home_id::text, m.away_id::text INTO v_key, v_league, v_hk, v_ak FROM public.cs2_matches m WHERE m.id = split_part(v_ev, ':', 2)::bigint;
    v_refs := jsonb_build_array(jsonb_build_object('provider', 'pandascore', 'id', v_key));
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
    ELSE SELECT m.home, m.away INTO v_hk, v_ak FROM public.nhl_matches m WHERE m.provider = v_provider AND m.provider_match_id = v_ref; END IF;
    v_key := concat_ws('|', v_hk, v_ak, to_char((p_start - interval '10 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD'));
  END IF;
  IF coalesce(v_hk, '') = '' OR coalesce(v_ak, '') = '' OR v_hk = v_ak OR v_key IS NULL THEN RETURN NULL; END IF;
  IF v_ref IS NOT NULL THEN v_refs := jsonb_build_array(jsonb_build_object('provider', v_provider, 'id', v_ref)); END IF;
  v_league := coalesce(v_league, CASE v_lg WHEN 'E0' THEN 'Premier League' WHEN 'E1' THEN 'Championship' WHEN 'SC0' THEN 'Scottish Premiership' WHEN 'D1' THEN 'Bundesliga' WHEN 'I1' THEN 'Serie A' WHEN 'SP1' THEN 'La Liga'
    WHEN 'F1' THEN 'Ligue 1' WHEN 'N1' THEN 'Eredivisie' WHEN 'B1' THEN 'Jupiler Pro League' WHEN 'P1' THEN 'Liga Portugal' WHEN 'T1' THEN 'Süper Lig' WHEN 'G1' THEN 'Super League (Grecja)' ELSE v_lg END, upper(v_sport));
  INSERT INTO public.sport_matches (sport, match_key, league, home, away, home_key, away_key, start_at, refs)
  VALUES (v_sport, v_key, v_league, s->>'home', s->>'away', v_hk, v_ak, p_start, v_refs) ON CONFLICT (sport, match_key) DO NOTHING;
  SELECT m.id INTO v_id FROM public.sport_matches m WHERE m.sport = v_sport AND m.match_key = v_key;
  RETURN v_id;
END $function$;

CREATE OR REPLACE FUNCTION app_private.odds_votes_set_match()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  NEW.match_id := app_private.odds_vote_match(NEW.section, NEW.event_start, NEW.snapshot);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Kciuk zapisuje się zawsze; bez wiersza meczu zostanie po prostu bez wyniku.
  RAISE WARNING 'odds_vote_match_failed item=% %', NEW.item, SQLERRM; NEW.match_id := NULL; RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS odds_votes_set_match ON app_private.odds_votes;
CREATE TRIGGER odds_votes_set_match BEFORE INSERT ON app_private.odds_votes FOR EACH ROW EXECUTE FUNCTION app_private.odds_votes_set_match();

-- Wynik zakładu z kciuka: 'won', 'lost', 'void' albo NULL (brak wyniku lub rynek, którego nie rozliczamy, np. zawodnicy NBA). Nazwy rynków sprowadzone do nazw z typów.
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
    WHEN v_market = 'NBA_TOTAL' THEN 'NBA_TOTAL_POINTS' WHEN v_market = 'NHL_TOTAL' THEN 'NHL_TOTAL_GOALS' WHEN v_market = 'NHL_TOTAL60' THEN 'NHL_TOTAL_GOALS_60' WHEN v_market = 'NHL_REGULATION' THEN 'NHL_WINNER_60' ELSE v_market END;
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

-- Wszystkie kciuki jednej osoby z wynikiem zakładu. User API podaje tu tylko identyfikator zalogowanego.
CREATE OR REPLACE FUNCTION app_private.vote_results(p_user uuid)
 RETURNS TABLE(section text, vote text, start_at timestamptz, result text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
  SELECT 'tip', r.reaction::text, COALESCE(e.scheduled_at, sm.start_at),
    CASE WHEN p.status = 'withdrawn' THEN 'void' ELSE (SELECT s.result FROM public.published_tip_settlements s WHERE s.tip_id = p.id ORDER BY s.revision DESC LIMIT 1) END
  FROM app_private.published_tip_reactions r JOIN public.published_tips p ON p.id = r.tip_id
    LEFT JOIN public.tennis_events e ON e.id = p.event_id LEFT JOIN public.sport_matches sm ON sm.id = p.match_id
  WHERE r.auth_user_id = p_user AND p.status IN ('published','settled','withdrawn')
  UNION ALL
  SELECT o.section, o.vote, o.event_start, CASE WHEN o.event_start <= now() THEN app_private.odds_vote_result(o.item, o.section, o.snapshot, o.match_id) END
  FROM app_private.odds_votes o WHERE o.auth_user_id = p_user
$function$;
REVOKE ALL ON FUNCTION app_private.odds_vote_match(text,timestamptz,jsonb), app_private.odds_votes_set_match(), app_private.odds_vote_result(text,text,jsonb,uuid), app_private.vote_results(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.vote_results(uuid) TO predyktor_user_api;

-- Głosy oddane przed tą zmianą.
UPDATE app_private.odds_votes SET match_id = app_private.odds_vote_match(section, event_start, snapshot) WHERE match_id IS NULL;
COMMIT;
