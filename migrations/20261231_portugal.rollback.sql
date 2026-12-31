-- Cofa 20261231_portugal.sql. Usuwa też zebrane kursy tych dwóch firm. Loginy *_login_prod usuwa się wcześniej osobno.
BEGIN;
DELETE FROM public.football_matches WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.nba_player_lines WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.nba_matches WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.nhl_matches WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.nfl_matches WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.euroleague_matches WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.tennis_book_matches WHERE provider IN ('placard_pt','solverde_pt');
DELETE FROM public.bookmakers WHERE provider IN ('placard_pt','solverde_pt');
DO $$ DECLARE p text; BEGIN
  FOREACH p IN ARRAY ARRAY['placard_pt','solverde_pt'] LOOP EXECUTE format('DROP OWNED BY %I', 'predyktor_' || p || '_ingest'); EXECUTE format('DROP ROLE %I', 'predyktor_' || p || '_ingest'); END LOOP;
END $$;
COMMIT;
