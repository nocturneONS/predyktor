-- 25.12.2026, decyzja właściciela (14:11): koniec rynku francuskiego. Usuwa kursy firm _fr, tabele tenisa innych krajów, konto zapisu i kraj w ustawieniach.
-- Polskie dane bez zmian. Struktury przywraca 20261225_france_ingest.sql i 20261225_user_country.sql; usuniętych kursów nie.
BEGIN;
DELETE FROM public.football_matches WHERE provider LIKE '%\_fr';  -- kursy, historia i prognozy kaskadowo
DELETE FROM public.nba_matches WHERE provider LIKE '%\_fr';
DELETE FROM public.nhl_matches WHERE provider LIKE '%\_fr';
DELETE FROM public.bookmakers WHERE country = 'fr';
DROP FUNCTION IF EXISTS public.tennis_book_save_odds(text, jsonb);
DROP TABLE IF EXISTS public.tennis_book_odds, public.tennis_book_matches;
DO $$ DECLARE p record; BEGIN
  FOR p IN SELECT schemaname, tablename FROM pg_policies WHERE policyname = 'france_own' LOOP EXECUTE format('DROP POLICY france_own ON %I.%I', p.schemaname, p.tablename); END LOOP;
END $$;
DROP OWNED BY predyktor_france_ingest_login_prod;
DROP OWNED BY predyktor_france_ingest;
DROP ROLE predyktor_france_ingest_login_prod;
DROP ROLE predyktor_france_ingest;
UPDATE app_private.user_settings SET locale = 'pl-PL', timezone = 'Europe/Warsaw', updated_at = now() WHERE locale LIKE 'fr%';
ALTER TABLE app_private.user_settings DROP COLUMN IF EXISTS country;
COMMIT;
