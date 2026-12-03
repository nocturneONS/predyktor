# BETFAN Cloudflare Worker — staging rollout

## Scope

This branch ports the BETFAN Worker implementation onto the current `main` commit. It does not merge or alter the eFortuna work and does not enable production writes.

## Staging configuration

- Worker: `predyktor-betfan-ingest-staging`
- Placement: Frankfurt (`aws:eu-central-1`)
- Hyperdrive: existing PREDYKTOR Neon Hyperdrive binding
- `PROVIDER_MODE=dry-run`
- `WRITE_ENABLED=false`
- No Cron Trigger is configured
- `/health` is read-only; all operational endpoints require `Authorization: Bearer <INGEST_TOKEN>`

## Implemented

- ATP, WTA, WTA-125 and Challenger category discovery.
- Warsaw today/tomorrow window; doubles and started/live matches are excluded.
- Sequential provider requests with a 250 ms minimum interval and immediate stop on 403/429.
- Full event/game/outcome catalogue persistence and current/history odds tables.
- Initial mapping of pending predictions using canonical/confirmed player aliases and participant-order-independent player IDs.
- Shared PostgreSQL advisory lock `(20261203, 1)` with eFortuna.
- Events with a missing provider timestamp remain eligible for prediction matching; dated events outside the Warsaw today/tomorrow window remain excluded.

## Validation and deployment

The validation workflow runs TypeScript, unit tests and Wrangler dry-run. The staging deployment workflow runs on this branch and deploys only the dry-run Worker, then checks `/health`.

The Worker secret `INGEST_TOKEN` is optional during the initial health-only deployment. To unlock `/discover` and `/dry-run`, add a repository Actions secret named `BETFAN_INGEST_TOKEN` and rerun the staging deployment workflow; the workflow provisions it as a Cloudflare Worker secret. Do not put the token in source control or `wrangler.betfan.toml`.

## Not yet migrated

This is not feature parity with `scripts/refresh_betfan.py`. The following remain on the existing Python/GitHub Actions path:

1. Refreshing existing mapped strategy outcome IDs via `game-outcomes-data`.
2. Full canonical player universe parity from the historical CSV archive and ambiguous alias review workflow.
3. Refreshing already mapped predictions/outcome IDs on later runs.
4. MTO alerts, Hades/Zeus/Hera ledger and settlement coordination.
5. Publishing dashboard JSON to `predyktor-www`.

## Production rollout gate

Do not enable writes or Cron Triggers, and do not disable existing GitHub Actions, until staging is reconciled against the Python importer for the same provider snapshot, including category/event/market/outcome/current-odds counts, player mapping, retries, upstream 403/429 behavior and database locking.

Target production schedule after parity validation: BETFAN every four hours at HH:50 UTC.
