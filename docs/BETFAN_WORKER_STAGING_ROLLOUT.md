# BETFAN Worker — rollout notes

## Current production architecture

BETFAN ingestion is catalogue-only. The Cloudflare Odds Orchestrator calls the BETFAN Worker:

1. `GET /discover` for eligible upcoming singles in ATP, WTA, WTA-125 and Challenger.
2. `POST /odds-sync` in bounded batches of 1–5 events.
3. The Worker fetches event details and persists the offer exclusively to Neon Catalog.

The only source of current BETFAN prices is `betfan_catalog_odds_current`. Market/outcome metadata lives in `betfan_catalog_markets` and `betfan_catalog_outcomes`; history lives in `betfan_catalog_odds_history`.

## Kept dependencies

- `tennis_event_provider_ids` links a Betfan catalogue event to an existing canonical tennis event for public API presentation.
- `betfan_player_aliases` and `betfan_alias_review` support participant identity resolution.
- These tables are not alternative odds stores.

## Retired legacy path

The per-prediction BETFAN path has been removed:
- `/sync` and `/postprocess` endpoints.
- Prediction-specific event/market/outcome/odds tables.
- `predictions.betfan_*` snapshots.
- The standalone Python ingestion script and its legacy implementation.

The current orchestrator uses only `/odds-sync` and verifies that prediction tables were not touched. The public API reads BETFAN prices only from Neon Catalog. It does not fall back to shared bookmaker tables or a prediction snapshot.

## Deployment and migration

The code changes are prepared on branch `chore/betfan-catalog-only`. Apply migration `migrations/20261206_betfan_catalog_only.sql` after the updated Worker and public API code are deployed. The migration drops only the legacy tables/columns and the duplicate price column from `betfan_catalog_outcomes`; it preserves the catalogue's current-price and history tables, canonical event links, and player alias tables.

Before production migration, confirm that the legacy tables remain empty and that `betfan_catalog_outcomes.odds` matches `betfan_catalog_odds_current.odds` for every priced outcome.
