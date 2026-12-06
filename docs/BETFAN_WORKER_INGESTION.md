# BETFAN Worker-owned catalogue ingestion

## Production data path

- Cloudflare Odds Orchestrator is the scheduler.
- BETFAN Worker performs upstream API requests.
- The Worker writes BETFAN events, markets, outcomes, current prices and price history exclusively to Neon Catalog.
- `tennis_event_provider_ids` is used only to link a catalog event to an existing canonical tennis event. It is not a second odds store.
- The Worker does not write prediction mappings, prediction snapshots, or bookmaker prices into shared `tennis_event_markets` / `tennis_event_outcomes`.

## Endpoints

- `GET /health`: worker and database health.
- `GET /discover`: eligible upcoming singles from ATP, WTA, WTA-125 and Challenger.
- `POST /odds-sync`: authenticated batches of 1–5 event references; fetches details and persists only Neon Catalog.
- `GET /dry-run`: non-production diagnostics without database writes.

Legacy `/sync` and `/postprocess` endpoints have been retired. The old per-prediction BETFAN mapping tables and `predictions.betfan_*` snapshots are removed.

## Safety and correctness

- `/odds-sync` requires Worker secret `SYNC_TOKEN`.
- Production writes require `PROVIDER_MODE=write` and `WRITE_ENABLED=true`.
- Each event is persisted in its own transaction under the existing advisory lock.
- Missing or invalid prices are removed from `betfan_catalog_odds_current`; they are not replaced from another table or provider.
- Current prices are read only from `betfan_catalog_odds_current`; history is read only from `betfan_catalog_odds_history`.
- Provider errors are isolated to the BETFAN step; other providers continue independently.

## Orchestration

The central Cloudflare workflow calls `/discover` and then `/odds-sync` in bounded sequential batches. No separate GitHub Actions BETFAN ingestion job or Python odds-ingestion path is used. The remaining `scripts/resolve_betfan_alias.py` command is an administrative alias-review tool, not an odds collector.
