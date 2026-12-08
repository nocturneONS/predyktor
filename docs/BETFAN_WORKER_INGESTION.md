# BETFAN Worker — wspólny zapis dostawcy

## Production data path

- Cloudflare Odds Orchestrator remains the scheduler.
- BETFAN Worker remains responsible for Betfan-specific upstream API requests, rate limiting, retries and detail fetching.
- After discovery, Betfan fixtures are normalized and persisted through the shared provider schema used by every bookmaker.
- Canonical identity is stored in `tennis_event_provider_ids`; markets, outcomes/current prices and opening-price history are stored in `tennis_event_markets`, `tennis_event_outcomes` and `tennis_event_odds_history`.
- `approved_market_kind` / `approved_selection` gate model/API-supported markets, not persistence. Secondary markets and their line specifiers are retained.
- Betfan does not create canonical players/events. A fixture without one unique date + two-player match to the STS-seeded canonical event is skipped with diagnostics.

## Endpoints

- `GET /health`: worker and database health.
- `GET /discover`: eligible upcoming singles from ATP, WTA, WTA-125 and Challenger.
- `POST /odds-sync`: authenticated batches of 1–5 event references; fetches details and writes through the shared provider schema.
- `GET /dry-run`: non-production diagnostics without database writes.

Legacy `/sync` and `/postprocess` endpoints remain retired. The orchestrator still calls the same discovery and batch-sync endpoints; no Betfan upstream fetching behavior is changed by the storage refactor.

## Persistence and safety

- `/odds-sync` requires Worker secret `SYNC_TOKEN`.
- Production writes require `PROVIDER_MODE=write` and `WRITE_ENABLED=true`.
- Each event is persisted in its own transaction under the existing advisory lock.
- Market and outcome provider IDs are retained as text identifiers in the common schema.
- Market `gameType`, name, status and `argument` line are preserved. Every source market/outcome with a valid provider ID is written, whether approved or not.
- Current prices are stored in `tennis_event_outcomes.odds`; the first valid price observation is stored in `tennis_event_odds_history`, matching the shared provider contract.
- No write is made to prediction/strategy tables.
- Legacy `betfan_catalog_*` tables are not read or written by the refactored Worker or public API. They remain untouched until the idempotent data migration has been reviewed and verified.

## Orchestration

The central Cloudflare workflow calls `/discover` and then `/odds-sync` in bounded sequential batches. No separate GitHub Actions BETFAN ingestion job or Python odds-ingestion path is used. `scripts/resolve_betfan_alias.py` remains an administrative alias-review tool, not an odds collector.
