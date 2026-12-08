# BETFAN Worker — historical rollout and operations record

> Historical snapshot of the catalogue-only implementation as of 2026-12-06. The shared-provider refactor on `refactor/betfan-shared-provider-schema` supersedes the storage and API statements below. The legacy catalogue tables are retained only for migration/rollback until the shared-schema cutover is verified.

## Current production architecture

BETFAN odds ingestion is catalogue-only. The Cloudflare Odds Orchestrator is the sole scheduled entry point and calls the BETFAN Worker:

1. `GET /discover` for eligible upcoming singles in ATP, WTA, WTA-125 and Challenger.
2. `POST /odds-sync` in bounded batches of 1–5 events.
3. The Worker fetches event details and persists the offer exclusively to Neon Catalog.

The only source of current BETFAN prices is `betfan_catalog_odds_current`. Market/outcome metadata lives in `betfan_catalog_markets` and `betfan_catalog_outcomes`; history lives in `betfan_catalog_odds_history`.

## Kept dependencies

- `tennis_event_provider_ids` links a BETFAN catalogue event to an existing canonical tennis event for public API presentation.
- `betfan_player_aliases` and `betfan_alias_review` support participant identity resolution.
- `scripts/resolve_betfan_alias.py` is an administrative alias-review utility, not an ingestion process. It resolves names from the tennis archives and the active `tennis_players` registry; it does not depend on prediction history.
- These tables and tools are not alternative odds stores.

## Retired legacy path

The per-prediction BETFAN collection/mapping path has been removed:

- legacy `/sync` and `/postprocess` endpoints;
- prediction-specific event/market/outcome/odds tables;
- `predictions.betfan_*` snapshots;
- the former BETFAN odds feed in prediction exports.

The current orchestrator uses only `/odds-sync`. The Worker writes only the BETFAN catalogue and does not write prediction or strategy tables. The public API reads BETFAN prices from Neon Catalog.

The separate PREDYKTOR prediction pipeline remains active for model predictions, settlement and strategy exports. It is not a BETFAN odds collector and no longer emits the empty `betfan-upcoming.json` compatibility artifact. Canonical fixtures and bookmaker prices are served by `predyktor-public-api`.

## Migration status

Migration `migrations/20261206_betfan_catalog_only.sql` has already been applied as part of the catalogue-only cutover. It removed the legacy per-prediction BETFAN tables/columns and preserved the catalogue tables, canonical event links and player alias tables. Treat the migration file as a historical schema change; do not rerun or modify production data as part of routine cleanup.

## Deployment

- The central odds-ingestion workflow deploys the BETFAN adapter as part of the provider stack when configured paths change on `main`.
- The separately gated `deploy-betfan-production.yml` workflow is retained only as a manual recovery path.
- Neither deployment workflow is a data-collection scheduler.
