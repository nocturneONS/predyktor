# BETFAN Worker-owned ingestion

## Production data path

- GitHub Actions remains the central orchestrator and dashboard publisher.
- The BETFAN Worker performs all BETFAN upstream API calls and writes provider catalogue, prediction mappings, current odds and odds history to NeonDB through Hyperdrive.
- GitHub Actions no longer runs `scripts/refresh_betfan.py --ingest-only` or uses `NEON_DATABASE_URL` for BETFAN ingestion.
- The existing `--postprocess-only` Python step remains in GitHub Actions because it runs MTO alerts, strategy ledger and dashboard export, not provider ingestion.
- The Worker has no independent Cron Trigger. The central pipeline is the only scheduler.

## Bounded execution

1. `GET /discover` calls the four BETFAN category endpoints and returns eligible event references.
2. GitHub Actions submits at most five event references per authenticated `POST /sync`.
3. Each sync invocation fetches event details sequentially, maps predictions for those events, and persists the catalog in per-event transactions.
4. After all event batches, GitHub Actions calls authenticated `POST /postprocess?offset=N&limit=50`. Each invocation refreshes at most 50 unique mapped outcome IDs and returns `next_offset` until complete.

This keeps category discovery, event detail ingestion and mapped-outcome refresh in separate bounded invocations. Batch sizes must not be increased without reviewing Worker CPU, subrequest, wall-time and database metrics.

## Safety and correctness

- `/sync` and `/postprocess` require Worker secret `SYNC_TOKEN`.
- Production writes require `PROVIDER_MODE=write` and `WRITE_ENABLED=true`.
- Event batches are limited to 1–5 entries; mapped-outcome pages are limited to 1–50 unique IDs.
- The existing per-event transactions and advisory lock remain in use.
- Odds history is written by the existing logic; mapped-outcome history is added only when the observed price changes.
- Provider errors are isolated to the BETFAN step. Other providers and dashboard publication continue.
- Do not configure `cpu_ms` in Wrangler on the Cloudflare Free plan.

## Required repository secret

Add a unique random `BETFAN_SYNC_TOKEN` Actions secret to `nocturneONS/predyktor`. The production deployment workflow installs the same value as Worker secret `SYNC_TOKEN`. Do not reuse the LVBet or eFortuna token.
