-- 31.12.2026: 1xBet z Hiszpanii i Betsson z Włoch. Wymaga 20261231_germany.sql.
-- Tylko nowe role i polityki na własne wiersze. Firmy są wyłączone (active = false), więc nie wchodzą do żadnych porównań.
BEGIN;
DO $$
DECLARE tab text; p text; r text;
BEGIN
  FOREACH p IN ARRAY ARRAY['onexbet_es','betsson_it'] LOOP
    r := 'predyktor_' || p || '_ingest';
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r);
    FOREACH tab IN ARRAY ARRAY['football_matches','football_odds','football_odds_history','nba_matches','nba_odds','nba_player_lines','nhl_matches','nhl_odds','nfl_matches','nfl_odds','euroleague_matches','euroleague_odds','tennis_book_matches','tennis_book_odds'] LOOP
      EXECUTE format('GRANT SELECT, INSERT%s ON public.%I TO %I', CASE WHEN tab = 'football_odds_history' THEN '' ELSE ', UPDATE' END, tab, r);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p || '_own', tab);
      EXECUTE format('CREATE POLICY %I ON public.%I TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', tab, r, p, p);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.football_save_odds(text, jsonb), public.nba_save_odds(text, jsonb), public.nhl_save_odds(text, jsonb), public.nfl_save_odds(text, jsonb), public.euroleague_save_odds(text, jsonb), public.tennis_book_save_odds(text, jsonb) TO %I', r);
  END LOOP;
END $$;
INSERT INTO public.bookmakers (provider, country, name, active) VALUES ('onexbet_es', 'es', '1xBet', false), ('betsson_it', 'it', 'Betsson', false) ON CONFLICT (provider) DO NOTHING;
COMMIT;
