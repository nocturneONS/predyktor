# Provider ingestion with Cloudflare Workflows

Production provider ingestion runs inside Cloudflare Workflows. The existing Worker Cron Triggers are retained only as schedulers because this Cloudflare account's current Workers plan rejects cron schedules attached directly to Workflow definitions.

## Production topology

| Provider | Scheduler Worker | Workflow | Cron (UTC) | Location |
|---|---|---|---|---|
| BETFAN | `predyktor-betfan-ingest` | `predyktor-betfan-sync` | `50 */4 * * *` | Frankfurt (`aws:eu-central-1`) |
| eFortuna | `predyktor-efortuna-ingest-prod` | `predyktor-efortuna-sync` | `10 */4 * * *` | Frankfurt (`aws:eu-central-1`) |

The scheduled handler creates a Workflow instance through its Workflow binding. Provider discovery, mapping and database persistence execute in the Workflow entrypoint, not in the Cron handler.

Both Workflows use the existing Hyperdrive binding `HYPERDRIVE` (`16702b5fd9fa453693895cdb3b3e0a29`) and production write-mode variables. The existing player/event mappings and odds-history persistence remain in the provider modules.

## Retry policy

- Each provider pipeline is currently one durable Workflow step with a 30-minute per-attempt timeout.
- Transient failures receive up to three retries with exponential backoff starting at one minute.
- Provider HTTP 403 and 429 errors are converted to `NonRetryableError`, preserving the existing no-retry policy for blocks and rate limits.
- Database writes retain their existing transaction/upsert and odds-change detection behaviour.

## Deployment

The `.github/workflows/deploy-provider-workflows-production.yml` workflow validates TypeScript, unit tests and Wrangler dry-runs before deploying both production Workers and Workflow definitions.

Production config files:
- `wrangler.betfan.production.toml`
- `wrangler.efortuna.production.toml`

To enable schedules directly on Workflow definitions later, move the cron expressions from the Worker `[triggers]` sections into each `[[workflows]]` `schedules` field after upgrading the Cloudflare Workers plan to one that supports scheduled Workflows.
