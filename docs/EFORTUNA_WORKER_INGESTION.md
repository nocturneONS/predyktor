# eFortuna Worker-owned ingestion

## Production data path

- GitHub Actions orchestrates the provider cycle and remains responsible for post-processing, exports and dashboard publication.
- The Frankfurt eFortuna Worker calls the provider API and writes fixtures, markets, outcomes and changed odds to NeonDB through the existing Hyperdrive binding.
- GitHub Actions never receives or uses `NEON_DATABASE_URL` for eFortuna ingestion.
- The eFortuna Worker is not independently scheduled. The central PREDYKTOR pipeline remains the only scheduler.

## Bounded execution

Discovery is orchestrated as separate Worker HTTP requests:
1. `/catalogue?time_filters=today,tomorrow` returns the two catalogues.
2. GitHub Actions filters eligible tournament/filter pairs and calls `/probe-tournament` once per tournament. Each call handles one tournament only.
3. GitHub Actions deduplicates fixtures and sends batches of at most five to authenticated `POST /sync`.
4. Each sync invocation fetches markets sequentially and persists each fixture in its own database transaction.

This avoids one Worker invocation traversing the entire tournament catalogue or all fixtures. The initial batch size is deliberately conservative; change it only after observing CPU, subrequest, wall-time and database metrics.

## Safety and correctness

- `/sync` requires the `SYNC_TOKEN` Worker secret and accepts only 1–5 fixtures.
- Production writes require both `PROVIDER_MODE=write` and `WRITE_ENABLED=true`.
- The existing eFortuna sync module preserves canonical player resolution, provider event mapping, market/outcome upserts and odds-history insertion only when odds change.
- A failed fixture transaction is rolled back independently by `syncFixtures`.
- Provider failures are reported in the batch response; GitHub continues remaining batches and reports the eFortuna step as failed without blocking other provider ingestion or dashboard publication.
- Upstream retries are limited to two attempts with a five-second delay. A batch is retried once by the orchestrator when the HTTP request itself fails.
- Do not configure `cpu_ms` in Wrangler on the Cloudflare Free plan.

## Required repository secret

Add `EFORTUNA_SYNC_TOKEN` to the `nocturneONS/predyktor` GitHub repository Actions secrets. The eFortuna production deploy workflow installs the same value as the Worker secret `SYNC_TOKEN`. Use a unique random token; do not reuse the LVBet token.
