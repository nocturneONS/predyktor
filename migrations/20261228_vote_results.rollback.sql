-- Wiersze dopisane do sport_matches zostają: bez typów nic nie znaczą.
BEGIN;
DROP FUNCTION IF EXISTS app_private.vote_results(uuid);
DROP FUNCTION IF EXISTS app_private.odds_vote_result(text,text,jsonb,uuid);
DROP TRIGGER IF EXISTS odds_votes_set_match ON app_private.odds_votes;
DROP FUNCTION IF EXISTS app_private.odds_votes_set_match();
DROP FUNCTION IF EXISTS app_private.odds_vote_match(text,timestamptz,jsonb);
ALTER TABLE app_private.odds_votes DROP COLUMN IF EXISTS match_id;
COMMIT;
