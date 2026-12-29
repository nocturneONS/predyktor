-- Cofnięcie usuwa zebrane kursy NBA. Tenis i piłka bez zmian.
DROP FUNCTION IF EXISTS public.nba_save_odds(text, jsonb);
DROP TABLE IF EXISTS public.nba_odds, public.nba_matches;
