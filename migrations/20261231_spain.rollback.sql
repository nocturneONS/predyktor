-- Cofa 20261231_spain.sql. Usuwa też zebrane kursy tej firmy. Loginy *_login_prod usuwa się wcześniej osobno.
BEGIN;
DELETE FROM public.football_matches WHERE provider IN ('williamhill_es');
DELETE FROM public.nba_player_lines WHERE provider IN ('williamhill_es');
DELETE FROM public.nba_matches WHERE provider IN ('williamhill_es');
DELETE FROM public.nhl_matches WHERE provider IN ('williamhill_es');
DELETE FROM public.nfl_matches WHERE provider IN ('williamhill_es');
DELETE FROM public.euroleague_matches WHERE provider IN ('williamhill_es');
DELETE FROM public.tennis_book_matches WHERE provider IN ('williamhill_es');
DELETE FROM public.bookmakers WHERE provider IN ('williamhill_es');
DO $$ DECLARE p text; BEGIN
  FOREACH p IN ARRAY ARRAY['williamhill_es'] LOOP EXECUTE format('DROP OWNED BY %I', 'predyktor_' || p || '_ingest'); EXECUTE format('DROP ROLE %I', 'predyktor_' || p || '_ingest'); END LOOP;
END $$;
COMMIT;
