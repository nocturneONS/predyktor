# PREDYKTOR bookmaker odds orchestrator

The central odds orchestrator coordinates six bookmaker providers: Betclic, BETFAN, eFortuna, LVBet, Superbet and STS.

## Ingestion architecture

- The Cloudflare Cron Trigger on the orchestrator is the only scheduled entry point for bookmaker odds collection.
- The orchestrator dispatches six independent Cloudflare Workflows: Betclic, BETFAN, eFortuna, LVBet, Superbet and STS. Each provider has its own Workflow definition and per-instance subrequest budget.
- Each provider Workflow has a concurrency limit of one, preventing overlapping ingestion runs for that provider while allowing different providers to run independently.
- The lightweight orchestrator starts provider Workflows; provider-specific Workers perform discovery, fetch and persistence.
- BETFAN is called by the orchestrator like the other providers: GET discovery, then POST `/odds-sync` in batches of five. The endpoint writes only to the dedicated `betfan_catalog_*` tables. It does not write prediction or strategy tables.
- eFortuna, LVBet, Superbet, Betclic and STS use their provider-specific discovery and sync endpoints and their configured batch sizes.
- Each provider continues independently if another provider fails; a provider's subrequest consumption cannot starve another provider.
- Provider Workflow instance IDs use the format `odds-<provider>-<run-key>`. Query `/status?id=<instance_id>` to inspect a specific provider run.
- Write steps are not automatically retried, to avoid duplicate side effects after an ambiguous network failure. Discovery GET steps retry up to three times.
- The Cron Trigger invokes the lightweight dispatcher on its UTC minute gates; it dispatches provider Workflows only at the six configured Europe/Warsaw run slots.
- The production orchestrator write gate is configured separately from provider feature flags.

## API

- `GET /health` — service metadata and provider configuration.
- `POST /start` — protected creation of provider Workflows; returns HTTP 409 until `ENABLE_WRITES=true`.
- `GET /status?id=<instance_id>` — protected status for the provider Workflow identified by its instance ID.

Set secrets with Wrangler (never commit values):

- `ORCHESTRATOR_TOKEN`
- `BETFAN_SYNC_TOKEN`
- `EFORTUNA_SYNC_TOKEN`
- `LVBET_SYNC_TOKEN`
- `SUPERBET_SYNC_TOKEN`
- `STS_SYNC_TOKEN`
- Provider-specific tokens required by the corresponding adapters

## Deployment

- `.github/workflows/deploy-odds-orchestrator-production.yml` is the central production deployment path for the bookmaker ingestion stack. It deploys the BETFAN adapter, Betclic adapter and orchestrator when one of its configured paths changes on `main`.
- `.github/workflows/deploy-betfan-production.yml` is a separately gated, manual recovery path for the BETFAN adapter only. It is not a scheduler and does not start a second collection cycle.
- The BETFAN Worker has no independent Cron Trigger. It is invoked by its provider Workflow through the orchestrator.
- A change under a shared worker path may trigger the central deployment workflow and deploy multiple components. Review the workflow's path filters and deploy steps before merging shared-code changes.

## Scope boundary

The odds orchestrator does not run or modify:

- prediction generation or ML;
- prediction settlement;
- strategy ledger updates;
- MTO alert refresh;
- prediction or strategy dashboard exports.

It orchestrates bookmaker odds collection and writes provider odds to NeonDB. BETFAN uses the dedicated odds-only catalogue; it does not call the retired prediction-specific sync/postprocess flow or write prediction tables.
