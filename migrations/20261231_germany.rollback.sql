-- Cofa 20261231_germany.sql. Usuwa też zebrane niemieckie kursy.
BEGIN;
DELETE FROM public.football_matches WHERE provider IN ('winamax_de','betano_de','betway_de');
DELETE FROM public.nba_player_lines WHERE provider IN ('winamax_de','betano_de','betway_de');
DELETE FROM public.nba_matches WHERE provider IN ('winamax_de','betano_de','betway_de');
DELETE FROM public.nhl_matches WHERE provider IN ('winamax_de','betano_de','betway_de');
DELETE FROM public.nfl_matches WHERE provider IN ('winamax_de','betano_de','betway_de');
DELETE FROM public.euroleague_matches WHERE provider IN ('winamax_de','betano_de','betway_de');
DELETE FROM public.bookmakers WHERE country = 'de';
DROP FUNCTION IF EXISTS public.tennis_book_save_odds(text, jsonb);
DROP TABLE IF EXISTS public.tennis_book_odds, public.tennis_book_matches;
DO $$ DECLARE p text; BEGIN
  FOREACH p IN ARRAY ARRAY['winamax_de','betano_de','betway_de'] LOOP EXECUTE format('DROP OWNED BY %I', 'predyktor_' || p || '_ingest'); EXECUTE format('DROP ROLE %I', 'predyktor_' || p || '_ingest'); END LOOP;
END $$;
COMMIT;
