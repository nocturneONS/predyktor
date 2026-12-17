# P1 staging official-results refresh — 2026-12-17

## Status

PARTIAL — staging connection and branch guard are now valid; official results refresh reached the isolated branch and attached five results. Full workflow remains failed because TennisScore returned HTTP 503 after three attempts for two ATP fallback dates. Retry after provider availability recovers.

## Run evidence

- Workflow: Refresh isolated staging event results
- Run: 50034114151 (run #16, failed run job retried after staging settings were corrected)
- Work branch: `fix/staging-official-results-refresh`
- Target Neon branch: `user-api-staging-isolated-2026-12-16` (`br-green-river-bhcbm40k`)
- Expected branch variable matched `br-green-river-bhcbm40k`; database target guard passed.
- Lookback: 14 days.

The corrected secret and expected branch variable were consumed successfully. No secret value is recorded here.

## Results and checks

- Official results loaded for matching: 441.
- Staging canonical events checked: 19.
- Newly attached in this run: 5; all five have `status=finished`, `result_type=regular`, and distinct source match IDs.
- Newly attached cancelled events: 0.
- Archive refresh status: partial. ATP TNS fallback returned HTTP 503 for 2026-12-13 and 2026-12-17 (the latter request resolved to the provider URL date 2026-12-18). The workflow reports two source errors after retries.
- WTA and remaining ATP archive batches succeeded. Existing archive rows were preserved. The workflow committed 17 annual archive CSV line changes to `fix/staging-official-results-refresh` (commit `5e00d52`).
- Workflow correctly remained failed because not all sources succeeded.
- Read-only SQL verification against the staging branch confirmed the five latest rows, finished status, unique source IDs, and no new cancelled outcomes.

No production database, roles, Worker, secret, or Hyperdrive was changed. Automatic settlement and publishing were not run.

## Next step

When TennisScore is available, manually dispatch `.github/workflows/refresh-staging-event-results.yml` on `fix/staging-official-results-refresh` with `lookback_days=14` and `confirm_staging_refresh=true`. Inspect the full report and verify duplicates, cancelled/finished statuses, and settlement outcomes before marking P1 complete. The current connected GitHub tool can inspect and rerun a failed job but cannot dispatch a new run with changed workflow inputs.
