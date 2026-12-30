DROP FUNCTION IF EXISTS app_private.settle_rule_proposals();
DROP INDEX IF EXISTS app_private.rule_proposals_unsettled;
ALTER TABLE app_private.rule_proposals DROP COLUMN IF EXISTS first_odds, DROP COLUMN IF EXISTS review_reason, DROP COLUMN IF EXISTS news, DROP COLUMN IF EXISTS ai, DROP COLUMN IF EXISTS ai_at, DROP COLUMN IF EXISTS result, DROP COLUMN IF EXISTS settled_at;
