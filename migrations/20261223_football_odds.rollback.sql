-- Cofnięcie usuwa zebrane kursy i wyniki piłkarskie. Tenis bez zmian.
DROP FUNCTION IF EXISTS public.football_save_odds(text, jsonb);
DROP TABLE IF EXISTS public.football_odds_history, public.football_odds, public.football_matches, public.football_results;
