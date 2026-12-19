-- Wycofanie 20261219_tip_votes_and_ranking.sql (tylko gdy tabela głosów nie ma wpisów "down",
-- inaczej najpierw je usunąć lub zachować kopię).
BEGIN;
REVOKE EXECUTE ON FUNCTION app_private.tip_vote_ranking(integer, integer) FROM predyktor_user_api;
DROP FUNCTION IF EXISTS app_private.tip_vote_ranking(integer, integer);
DROP TRIGGER IF EXISTS published_tip_reactions_vote_window ON app_private.published_tip_reactions;
DROP FUNCTION IF EXISTS app_private.enforce_tip_vote_window();
REVOKE UPDATE (reaction) ON app_private.published_tip_reactions FROM predyktor_user_api;
ALTER TABLE app_private.published_tip_reactions DROP CONSTRAINT IF EXISTS published_tip_reactions_vote_check;
UPDATE app_private.published_tip_reactions SET reaction = 'like' WHERE reaction = 'up';
ALTER TABLE app_private.published_tip_reactions ALTER COLUMN reaction SET DEFAULT 'like';
ALTER TABLE app_private.published_tip_reactions
  ADD CONSTRAINT published_tip_reactions_reaction_check CHECK (reaction = 'like');
ALTER TABLE app_private.published_tip_reactions DROP COLUMN IF EXISTS updated_at;
COMMIT;
