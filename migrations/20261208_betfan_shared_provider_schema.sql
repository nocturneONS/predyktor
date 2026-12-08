-- Move the legacy Betfan catalog into the same provider-neutral tables used
-- by STS, eFortuna, LVBet, Superbet and Betclic.
--
-- This migration is idempotent and intentionally does NOT drop the legacy
-- betfan_catalog_* tables. They remain available for rollback/audit until the
-- application and public API have been verified against the shared schema.
-- Only rows already linked to a canonical event are migrated. Unmatched
-- catalogue events are reported by the verification queries below and must
-- remain untouched until their canonical event can be safely resolved.

BEGIN;

-- Backfill canonical provider metadata needed by the shared public API. The
-- legacy catalog event rows remain intact for rollback and unmatched-event review.
UPDATE tennis_event_provider_ids ep
SET raw_payload = COALESCE(ep.raw_payload, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'event_name', bce.event_name,
      'participants', bce.participants,
      'category_id', bce.category_id,
      'tournament_name', bce.tournament_name,
      'location', bce.location
    )),
    last_seen_at = GREATEST(ep.last_seen_at, bce.last_seen_at)
FROM betfan_catalog_events bce
WHERE ep.provider = 'betfan'
  AND ep.provider_event_id = bce.event_id::text;

-- 1. Copy every legacy Betfan market, not only markets approved for prediction.
INSERT INTO tennis_event_markets (
  event_provider_id,
  provider_market_id,
  market_type_id,
  market_name,
  market_type_name,
  market_kind,
  approved_market_kind,
  specifiers,
  raw_payload,
  updated_at
)
SELECT
  ep.id,
  bcm.game_id::text,
  NULLIF(bcm.game_type, ''),
  bcm.game_name,
  bcm.game_name,
  NULLIF(bcm.game_type, ''),
  bcm.approved_market_kind,
  CASE
    WHEN bcm.argument IS NOT NULL AND btrim(bcm.argument) <> ''
      THEN jsonb_build_object('line', bcm.argument)
    ELSE '{}'::jsonb
  END,
  COALESCE(bcm.raw_payload, '{}'::jsonb),
  COALESCE(bcm.updated_at, now())
FROM betfan_catalog_markets bcm
JOIN betfan_catalog_events bce ON bce.event_id = bcm.event_id
JOIN tennis_event_provider_ids ep
  ON ep.provider = 'betfan'
 AND ep.provider_event_id = bce.event_id::text
ON CONFLICT (event_provider_id, provider_market_id) DO UPDATE SET
  market_type_id = EXCLUDED.market_type_id,
  market_name = EXCLUDED.market_name,
  market_type_name = EXCLUDED.market_type_name,
  market_kind = EXCLUDED.market_kind,
  approved_market_kind = EXCLUDED.approved_market_kind,
  specifiers = EXCLUDED.specifiers,
  raw_payload = EXCLUDED.raw_payload,
  updated_at = GREATEST(tennis_event_markets.updated_at, EXCLUDED.updated_at);

-- 2. Copy selections and their current prices. The legacy current-odds table
-- is the source of truth for price; do not rely on the optional old odds column.
INSERT INTO tennis_event_outcomes (
  market_id,
  provider_outcome_id,
  approved_selection,
  outcome_name,
  odds,
  previous_odds,
  display_status,
  raw_payload,
  updated_at
)
SELECT
  tm.id,
  bco.outcome_id::text,
  bco.approved_selection,
  bco.outcome_name,
  CASE WHEN bcc.odds > 1 THEN bcc.odds ELSE NULL END,
  NULL,
  bco.outcome_status,
  COALESCE(bco.raw_payload, '{}'::jsonb),
  COALESCE(bco.updated_at, now())
FROM betfan_catalog_outcomes bco
JOIN betfan_catalog_markets bcm
  ON bcm.game_id = bco.game_id
 AND bcm.event_id = bco.event_id
JOIN betfan_catalog_events bce ON bce.event_id = bcm.event_id
JOIN tennis_event_provider_ids ep
  ON ep.provider = 'betfan'
 AND ep.provider_event_id = bce.event_id::text
JOIN tennis_event_markets tm
  ON tm.event_provider_id = ep.id
 AND tm.provider_market_id = bcm.game_id::text
LEFT JOIN betfan_catalog_odds_current bcc
  ON bcc.outcome_id = bco.outcome_id
ON CONFLICT (market_id, provider_outcome_id) DO UPDATE SET
  approved_selection = EXCLUDED.approved_selection,
  outcome_name = EXCLUDED.outcome_name,
  odds = EXCLUDED.odds,
  display_status = EXCLUDED.display_status,
  raw_payload = EXCLUDED.raw_payload,
  updated_at = GREATEST(tennis_event_outcomes.updated_at, EXCLUDED.updated_at);

-- 3. Preserve the legacy opening/history point in the shared history table.
-- The shared schema intentionally stores one opening observation per outcome.
INSERT INTO tennis_event_odds_history (outcome_id, odds, observed_at)
SELECT DISTINCT ON (to2.id)
  to2.id,
  bch.odds,
  bch.observed_at
FROM betfan_catalog_odds_history bch
JOIN betfan_catalog_markets bcm ON bcm.game_id = bch.game_id AND bcm.event_id = bch.event_id
JOIN betfan_catalog_events bce ON bce.event_id = bcm.event_id
JOIN tennis_event_provider_ids ep
  ON ep.provider = 'betfan'
 AND ep.provider_event_id = bce.event_id::text
JOIN tennis_event_markets tm
  ON tm.event_provider_id = ep.id
 AND tm.provider_market_id = bcm.game_id::text
JOIN tennis_event_outcomes to2
  ON to2.market_id = tm.id
 AND to2.provider_outcome_id = bch.outcome_id::text
WHERE bch.odds > 1
ORDER BY to2.id, bch.observed_at ASC
ON CONFLICT (outcome_id) DO NOTHING;

COMMIT;

-- Verification: linked legacy rows versus rows now available in the shared
-- provider schema. Any unmatched catalog rows are intentionally left in place.
SELECT
  (SELECT COUNT(*) FROM betfan_catalog_events) AS legacy_events,
  (SELECT COUNT(*) FROM betfan_catalog_events bce
    JOIN tennis_event_provider_ids ep
      ON ep.provider = 'betfan' AND ep.provider_event_id = bce.event_id::text) AS linked_events,
  (SELECT COUNT(*) FROM betfan_catalog_markets bcm
    JOIN betfan_catalog_events bce ON bce.event_id = bcm.event_id
    JOIN tennis_event_provider_ids ep
      ON ep.provider = 'betfan' AND ep.provider_event_id = bce.event_id::text
    JOIN tennis_event_markets tm
      ON tm.event_provider_id = ep.id AND tm.provider_market_id = bcm.game_id::text) AS migrated_markets,
  (SELECT COUNT(*) FROM betfan_catalog_outcomes bco
    JOIN betfan_catalog_markets bcm ON bcm.game_id = bco.game_id AND bcm.event_id = bco.event_id
    JOIN betfan_catalog_events bce ON bce.event_id = bcm.event_id
    JOIN tennis_event_provider_ids ep
      ON ep.provider = 'betfan' AND ep.provider_event_id = bce.event_id::text
    JOIN tennis_event_markets tm
      ON tm.event_provider_id = ep.id AND tm.provider_market_id = bcm.game_id::text
    JOIN tennis_event_outcomes to2
      ON to2.market_id = tm.id AND to2.provider_outcome_id = bco.outcome_id::text) AS migrated_outcomes,
  (SELECT COUNT(*) FROM betfan_catalog_odds_history bch
    JOIN betfan_catalog_markets bcm ON bcm.game_id = bch.game_id AND bcm.event_id = bch.event_id
    JOIN betfan_catalog_events bce ON bce.event_id = bcm.event_id
    JOIN tennis_event_provider_ids ep
      ON ep.provider = 'betfan' AND ep.provider_event_id = bce.event_id::text
    JOIN tennis_event_markets tm
      ON tm.event_provider_id = ep.id AND tm.provider_market_id = bcm.game_id::text
    JOIN tennis_event_outcomes to2
      ON to2.market_id = tm.id AND to2.provider_outcome_id = bch.outcome_id::text
    JOIN tennis_event_odds_history th ON th.outcome_id = to2.id) AS migrated_history_rows;
