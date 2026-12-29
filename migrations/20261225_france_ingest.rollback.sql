-- Usuwa wyłącznie francuskie kursy i uprawnienia. Login (predyktor_france_ingest_login_prod) usuwa się osobno.
UPDATE public.bookmakers SET active = false WHERE country = 'fr';
DELETE FROM public.football_matches WHERE provider ~ '_fr$'; DELETE FROM public.nba_matches WHERE provider ~ '_fr$'; DELETE FROM public.nhl_matches WHERE provider ~ '_fr$'; DELETE FROM public.cs2_book_matches WHERE provider ~ '_fr$';
DROP FUNCTION IF EXISTS public.tennis_book_save_odds(text, jsonb); DROP TABLE IF EXISTS public.tennis_book_odds, public.tennis_book_matches;
DO $$ DECLARE r record; BEGIN FOR r IN SELECT tablename FROM pg_policies WHERE policyname = 'france_own' LOOP EXECUTE format('DROP POLICY france_own ON public.%I', r.tablename); END LOOP; END $$;
DROP OWNED BY predyktor_france_ingest; DROP ROLE IF EXISTS predyktor_france_ingest;
