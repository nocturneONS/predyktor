# PREDYKTOR bookmaker odds orchestrator

This Worker orchestrates bookmaker odds ingestion: BETFAN, eFortuna, LVBet, Superbet and iForBet.

## Current stage

- Dispatches six independent Cloudflare Workflows: Betclic, BETFAN, eFortuna, LVBet, Superbet and STS. Each provider has its own Workflow definition and therefore its own per-instance subrequest budget.
- Each provider Workflow has a concurrency limit of one, preventing overlapping ingestion runs for that provider while allowing different providers to run independently.
- The lightweight orchestrator starts the six provider workflows and does not perform bookmaker discovery or sync itself.
- BETFAN: GET discovery, POST `/odds-sync` in batches of five. This endpoint persists only the bookmaker catalog and explicitly skips prediction mapping and prediction-table writes.
- eFortuna: GET discovery for today/tomorrow, POST sync in batches of five.
- LVBet: GET discovery for 48 hours, then POST sync in batches of ten.
- Superbet: feature-flagged off by default; when enabled, GET discovery for 48 hours, then POST /sync in batches of three event references; ATP, WTA, WTA 125 and Challenger prematch singles only, including qualifying, excluding ITF and live.
- iForBet: feature-flagged off by default; when enabled, GET discovery for 48 hours, then POST /sync in batches of five event references; ATP, WTA, WTA 125 and Challenger prematch singles only, including qualifying, excluding ITF, doubles, outrights and live.
- Each provider continues independently if another provider fails; a provider's subrequest consumption cannot starve another provider.
- Provider Workflow instance IDs use the format `odds-<provider>-<run-key>`. Query `/status?id=<instance_id>` to inspect a specific provider run.
- Write steps are not automatically retried, to avoid duplicate side effects after an ambiguous network failure.
- Discovery GET steps retry up to three times.
- The Cloudflare Cron Trigger invokes the lightweight dispatcher on its UTC minute gates; it dispatches all six provider workflows only at the six configured Europe/Warsaw run slots.
- The production orchestrator write gate is configured separately from provider feature flags; new providers remain disabled until their own flag is enabled.

## API

- `GET /health` — service metadata.
- `POST /start` — protected creation of all six provider Workflows; returns HTTP 409 until `ENABLE_WRITES=true`.
- `GET /status?id=<instance_id>` — protected status for the provider Workflow identified by its instance ID.

Set secrets with Wrangler (never commit values):
- `ORCHESTRATOR_TOKEN`
- `BETFAN_SYNC_TOKEN`
- `EFORTUNA_SYNC_TOKEN`
- `LVBET_SYNC_TOKEN`
- `SUPERBET_SYNC_TOKEN`
- `IFORBET_SYNC_TOKEN`

## Scope boundary

This Workflow does not run or modify:
- prediction generation or ML;
- prediction settlement;
- strategy ledger updates;
- MTO alert refresh;
- prediction or strategy dashboard exports.

It only writes bookmaker odds through the provider Workers. BETFAN uses the dedicated odds-only endpoint; it does not call prediction mapping or mapped-outcome refresh. The legacy bookmaker trigger and all prediction-related jobs remain untouched until a separate, controlled cutover. Set SUPERBET_ENABLED=true only after the Superbet Worker has passed read-only preview and a bounded write test. Set IFORBET_ENABLED=true only after the iForBet Worker has passed read-only discovery, DB health and a bounded write test.
