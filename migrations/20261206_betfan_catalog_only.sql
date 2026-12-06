-- BETFAN has one source of truth: Neon Catalog.
-- The old per-prediction mapping/odds tables are empty and no longer used by
-- the production orchestrator, which calls only /odds-sync.
-- Keep tennis_event_provider_ids: it links catalogue fixtures to canonical events.

BEGIN;

DROP TABLE IF EXISTS betfan_odds_history;
DROP TABLE IF EXISTS betfan_odds_current;
DROP TABLE IF EXISTS betfan_market_outcomes;
DROP TABLE IF EXISTS betfan_events;

ALTER TABLE predictions
    DROP COLUMN IF EXISTS betfan_event_id,
    DROP COLUMN IF EXISTS betfan_odds,
    DROP COLUMN IF EXISTS betfan_updated_at;

-- Current prices belong only in betfan_catalog_odds_current.
ALTER TABLE betfan_catalog_outcomes
    DROP COLUMN IF EXISTS odds;

COMMIT;
