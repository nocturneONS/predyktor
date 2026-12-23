-- Cofnięcie usuwa zebrane kursy NHL. Tenis, piłka i NBA bez zmian.
DROP FUNCTION IF EXISTS public.nhl_save_odds(text, jsonb);
DROP TABLE IF EXISTS public.nhl_odds, public.nhl_matches;
