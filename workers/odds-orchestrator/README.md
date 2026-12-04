# PREDYKTOR odds orchestrator

This is the first migration milestone for bookmaker odds aggregation only.

## Current scope

- Read-only discovery against the existing BETFAN, eFortuna and LVBet Workers.
- Sequential requests to avoid adding provider load.
- A protected manual `POST /preflight` endpoint.
- No Neon writes, no provider sync calls, no dashboard export and no cron trigger.

## Deploying the preflight worker

Use `wrangler.odds-orchestrator.toml` and configure the Worker secret `ORCHESTRATOR_TOKEN`.
The secret is used only to protect the manual preflight endpoint. Do not reuse provider sync tokens.

## Endpoints

- `GET /health` — static health metadata; no provider calls.
- `POST /preflight` — calls only:
  - BETFAN `GET /discover`
  - eFortuna `GET /discover?time_filters=today,tomorrow`
  - LVBet `GET /discover?horizon_hours=48`

The discovery endpoints are read-only. This milestone intentionally does not write to Neon.

## Explicitly out of scope

Prediction schedules, prediction workflows, settlement, ML, and other PREDYKTOR jobs are not modified.
The existing GitHub-triggered bookmaker aggregation remains enabled until the full Cloudflare replacement,
including database postprocess and dashboard publication, has passed validation.
