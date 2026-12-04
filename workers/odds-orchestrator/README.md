# PREDYKTOR bookmaker odds orchestrator

This Worker orchestrates bookmaker odds ingestion: BETFAN, eFortuna, LVBet, Superbet and iForBet.

## Current stage

- Uses a Cloudflare Workflow for durable, sequential provider ingestion.
- BETFAN: GET discovery, POST `/odds-sync` in batches of five. This endpoint persists only the bookmaker catalog and explicitly skips prediction mapping and prediction-table writes.
- eFortuna: GET discovery for today/tomorrow, POST sync in batches of five.
- LVBet: GET discovery for 48 hours, then POST sync in batches of ten.
- Superbet: feature-flagged off by default; when enabled, GET discovery for 48 hours, then POST /sync in batches of three event references; ATP, WTA, WTA 125 and Challenger prematch singles only, including qualifying, excluding ITF and live.
- iForBet: feature-flagged off by default; when enabled, GET discovery for 48 hours, then POST /sync in batches of five event references; ATP, WTA, WTA 125 and Challenger prematch singles only, including qualifying, excluding ITF, doubles, outrights and live.
- Each provider continues independently if another provider fails.
- Write steps are not automatically retried, to avoid duplicate side effects after an ambiguous network failure.
- Discovery GET steps retry up to three times.
- The Cloudflare Cron Trigger invokes the orchestrator on its UTC minute gates; the handler dispatches only at the six configured Europe/Warsaw run slots.
- The production orchestrator write gate is configured separately from provider feature flags; new providers remain disabled until their own flag is enabled.

## API

- `GET /health` — service metadata.
- `POST /start` — protected Workflow creation; returns HTTP 409 until `ENABLE_WRITES=true`.
- `GET /status?id=<instance_id>` — protected Workflow status.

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
