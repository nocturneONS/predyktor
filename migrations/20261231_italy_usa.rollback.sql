-- Cofa 20261231_italy_usa.sql. Usuwa też zebrane kursy tych dwóch firm. Loginy *_login_prod usuwa się wcześniej osobno.
BEGIN;
DELETE FROM public.football_matches WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.nba_player_lines WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.nba_matches WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.nhl_matches WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.nfl_matches WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.euroleague_matches WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.tennis_book_matches WHERE provider IN ('sport888_it','polymarket_us');
DELETE FROM public.bookmakers WHERE provider IN ('sport888_it','polymarket_us');
DO $$ DECLARE p text; BEGIN
  FOREACH p IN ARRAY ARRAY['sport888_it','polymarket_us'] LOOP EXECUTE format('DROP OWNED BY %I', 'predyktor_' || p || '_ingest'); EXECUTE format('DROP ROLE %I', 'predyktor_' || p || '_ingest'); END LOOP;
END $$;
COMMIT;
