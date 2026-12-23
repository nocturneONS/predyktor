-- Cofnięcie możliwe, dopóki nie ma typów z match_id (typów opublikowanych nie usuwamy).
-- Potem: przywrócić widok i enforce_tip_vote_window z 20261219_tip_votes_and_ranking.sql oraz 20261218_owltips_phase1_history_contract_grants.sql.
DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.published_tips WHERE match_id IS NOT NULL) THEN RAISE EXCEPTION 'są typy z innych dyscyplin'; END IF; END $$;
DROP TRIGGER IF EXISTS sport_matches_auto_settle ON public.sport_matches;
DROP FUNCTION IF EXISTS app_private.auto_settle_on_match_result();
DROP FUNCTION IF EXISTS app_private.auto_settle_match_tips(uuid);
DROP FUNCTION IF EXISTS app_private.sport_tip_outcome(text,text,numeric,jsonb);
DROP TRIGGER IF EXISTS published_tips_match_guard ON public.published_tips;
DROP FUNCTION IF EXISTS public.published_tips_match_guard();
ALTER TABLE public.published_tips DROP CONSTRAINT IF EXISTS published_tips_one_match;
ALTER TABLE public.published_tips ALTER COLUMN event_id SET NOT NULL;
