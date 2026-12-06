# Provider onboarding and reliability checklist

This document is a mandatory design and rollout checklist for every new bookmaker/provider integration in PREDYKTOR. Read it before implementing or deploying a provider. It records lessons from repeated ingestion failures, including the LVBet production incident on 2026-12-04.

## Incident record: LVBet Cloudflare Worker 503

The first production sync attempted to discover all eligible fixtures, fetch group metadata and fetch every fixture's markets inside one Cloudflare Worker invocation. The invocation exceeded Cloudflare limits. Observability recorded:

- `Too many subrequests by single Worker invocation`
- `Worker exceeded CPU time limit`
- outcome `exceededCpu`
- observed wall time approximately 56.8 seconds
- GitHub Actions received HTTP 503

This was not caused by a missing GitHub token. The request reached the Worker, but the invocation exceeded platform execution limits. A previous integration had encountered a similar class of problem: ingestion work must be bounded and provider failures must not stop unrelated providers or dashboard publication.

## Mandatory architecture rules

1. **Bound every invocation.** Never fetch an unbounded catalogue and all event details/markets in one serverless invocation. Split work into bounded pages/batches with explicit `offset/limit`, cursor, or queue messages. Set a conservative maximum batch size and validate it server-side. Do not configure `cpu_ms` in Wrangler unless the Cloudflare account plan supports explicit CPU limits; the Free plan rejects that setting at deployment with API error `100328`.
2. **Budget the whole invocation.** Count upstream requests, database queries, CPU-heavy parsing, serialization, and connection setup. Leave headroom for database persistence and logging. Do not design to run right up to a platform timeout.
3. **Respect upstream rate limits.** Use provider-specific pacing, bounded concurrency, timeouts, retry with exponential backoff and jitter for transient failures (429/5xx/network errors). Do not retry permanent 4xx responses blindly. Avoid parallelism increases without measuring upstream behavior.
4. **Make batches resumable and idempotent.** Re-running a batch must not duplicate events, markets, outcomes, or odds history. Use stable provider IDs, database uniqueness/upserts, and an appropriate lock or lease to prevent overlapping writes. A failed batch must be safely retryable.
5. **Use one central scheduler.** The Cloudflare `predyktor-odds-orchestrator` owns the bookmaker collection Cron and dispatches provider Workflows. Provider-specific Workers are on-demand adapters and must not have independent Cron Triggers. Do not reintroduce the retired `provider-ingest` Worker or its deployment workflow.
6. **Isolate providers.** BETFAN, eFortuna, LVBet, and future providers must have independent ingestion outcomes. A provider failure should be visible and reported, but must not prevent successful providers' exports or publication. Keep the final pipeline status honest (failed/partial, not falsely green).
7. **Keep publication independent.** Export and publish all successfully available provider data even when one provider fails. Do not make a single provider's sync a hard prerequisite for dashboard publication.
8. **Instrument each stage.** Log provider name, batch/cursor, selected fixture count, upstream request count, successes/failures, markets/outcomes saved, changed odds, elapsed time, HTTP status, retry count, and a correlation/request ID where available. Never log credentials, authorization headers, cookies, or sensitive payload fields.
9. **Separate discovery from ingestion.** Prefer a cheap discovery/preview endpoint, then process bounded fixture batches. Do not repeat expensive full-catalogue work unnecessarily; if discovery is repeated per batch, measure and document that cost or persist a short-lived snapshot/cursor.
10. **Test platform limits before production.** Run type checks, unit tests, provider normalization fixtures, Wrangler/deployment dry-run, and a bounded read-only preview. Verify actual production health and database connectivity after deployment, then perform a small write batch before scaling up.
11. **Verify the complete data path.** Confirm database rows, provider/event/market/outcome counts, odds history behavior, generated JSON, frontend rendering, and that other providers still publish when this provider is deliberately unavailable.

## New-provider implementation checklist

- [ ] Identify upstream endpoints and required headers/auth; document which are public and which contain secrets.
- [ ] Capture representative fixtures for singles, doubles, cancelled/postponed events, missing markets, suspended selections, and changing odds.
- [ ] Normalize provider IDs, event times/time zones, players, tournament/group names, markets, selections, decimal odds, and statuses.
- [ ] Define stable uniqueness keys and idempotent upsert behavior before writing ingestion code.
- [ ] Set request timeout, rate pacing, bounded concurrency, retry/backoff, and explicit batch-size limits.
- [ ] Ensure each Worker invocation stays within CPU, subrequest, memory, wall-time, and DB-connection budgets.
- [ ] Add read-only health, discovery, and preview/probe endpoints where appropriate.
- [ ] Add per-stage and per-batch structured logs and useful error responses.
- [ ] Add provider-specific tests and test failure/retry paths.
- [ ] Integrate as a non-blocking provider stage in the central odds-orchestrator Workflow.
- [ ] Ensure export scripts tolerate absent/partial provider data and always produce valid JSON.
- [ ] Deploy only after validation; verify Worker health, DB connection, a small write, exported data, and frontend display.
- [ ] Record measured end-to-end runtime and data counts after the first successful production run.

## Current LVBet remediation

The current remediation branch `fix/lvbet-batched-sync-and-provider-isolation` implements:

- batches of at most 10 fixtures per Worker invocation, with validated offset/limit;
- no explicit `cpu_ms` setting in Wrangler because this production account is on Cloudflare Free; batching, rather than a plan-incompatible CPU setting, bounds each invocation;
- explicit Worker CPU/subrequest budgets in `wrangler.lvbet.production.toml`;
- separate bounded provider Workflow steps for each batch, retrying transient failures and continuing later batches;
- LVBet ingestion as a non-blocking workflow stage, so exports/publication continue if LVBet fails.

The batch size is an initial conservative value, not a universal constant. Revisit it only using observed production CPU time, subrequest count, latency, and provider response behavior.

## Operational acceptance criteria

A provider is not considered production-ready merely because its Worker deploys or its HTTP endpoint returns 200. It is ready only after a real end-to-end run demonstrates:

- all batches completed or failures are explicitly reported;
- database writes are present and idempotent;
- no unbounded Worker invocation or platform-limit errors occur;
- exports and frontend publication work;
- a provider outage does not block the other providers;
- metrics and logs are sufficient to diagnose a recurrence without guessing.

## BETFAN catalogue transaction batching

The BETFAN catalogue importer fetches event details with bounded concurrency, then persists each event's markets, outcomes, current prices, and observation history. Do not commit the remote Neon transaction after every fixture: round-trip commit latency can dominate the provider refresh even when upstream API requests are fast. Use per-event savepoints for failure isolation and commit a bounded group (currently 10 successful event transactions) at a time. Release savepoints on every skip/continue path, retain rollback-to-savepoint on an event failure, and commit the final partial group. Keep odds-history semantics unchanged: each successful poll remains an observation unless the product's history policy is deliberately changed.
