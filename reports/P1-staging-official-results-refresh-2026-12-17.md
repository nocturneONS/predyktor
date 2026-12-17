# P1 staging official-results refresh — 2026-12-17

## Status

PARTIAL — staging connectivity and branch guard are valid. TDI and WTA archive refreshes work. TNS previously worked and supplied one unique ATP result, so its code is retained. The isolated staging refresh now skips TNS; the normal pipeline keeps the default TNS fallback enabled.

After expanding date tolerance for delayed matches, the staging retry completed successfully: 14 events were checked and one new official result was attached. P1 remains incomplete because other events still need reconciliation, and prediction/coupon settlement was not run by this staging refresh command.

## Run evidence

- Target: Neon staging branch `user-api-staging-isolated-2026-12-16` (`br-green-river-bhcbm40k`).
- Workflow branch: `fix/staging-official-results-refresh`.
- Secret `STAGING_NEON_DATABASE_URL` and expected branch guard passed; no secret value is recorded.
- Lookback: 14 days.

### Earlier source behavior

- Run #17 (`50036683291`) succeeded. TNS retrieved ATP results and added one unique result not resolved by TDI on 2026-12-17. This confirms TNS was useful and should not be deleted.
- Run #16 (`50034114151`) retried valid credentials, attached five regular results, and had two TNS requests that ultimately failed with HTTP 503. These optional fallbacks made that refresh partial.
- The latest run #18 first attempt (`50140896151`) had transient TNS 503 messages, but TDI and TNS produced data and the archive report had no source errors. It failed because 19 eligible events were checked and zero new results were attached, not because of TNS.

### TDI-only staging retry

After disabling TNS only in the staging refresh path (PR #254), retried the same explicitly authorized staging job. Logs confirm `TNS fallback=skipped`; ATP TDI and WTA remained enabled and the archive report had `errors=[]`.

- Official results loaded for matching: 441.
The initial retry checked 14 events and attached none because the matcher required a date within one calendar day. That exposed a valid postponement case. Matching now uses the two-player identity pair as the primary key and permits a date difference of up to three days; a different pair and dates beyond the window are rejected, and duplicate candidates remain ambiguous.

- The follow-up staging retry checked 14 events, attached one new result, marked one event finished, and found no ambiguous candidates. The job completed successfully.
- Newly attached: Nicolas Zanellato vs Gonzalo Villanueva. The event was scheduled for 2026-12-14; TDI records the completed match on 2026-12-16 (two-day shift), with Villanueva winning 6-2, 6-1. Source: https://results.tennisdata.com/en/results/722319fc-20dc-45d3-b287-534e82286f2a
- Two other delayed TDI records were also confirmed in staging event metadata: Stefano Travaglia beat Kenta Miyoshi 6-2, 6-4, and Oriol Roca Batalla beat Nicolas Oliveira 6-2, 6-2, both completed on 2026-12-16. Their prediction rows remain unresolved until the settlement path is run and verified.
- A separate archive row for Kicker Nicolas vs Gomez Federico Agustin (2026-12-06) remains rejected: provider `ATP` reports winner B while `sets_a=2, sets_b=0` and score `7-5 7-5` indicate player A won. No result was attached for this contradictory row.
- TNS was logged as skipped; TDI/WTA archive collection completed with `errors=[]`.

The refresh command does not settle predictions or coupons; this remains a separate verification step.

## Code change

PR #254 keeps `scripts/archive_atp_results_tns.py` and the normal pipeline's default fallback. Only `scripts/refresh_event_results.py` calls `archive_recent_results(..., include_tns_fallback=False)`; TDI remains the primary ATP/Challenger source for this isolated staging refresh. Official settlement unit tests passed on commit `6732545b9988374e81ecb6a187dcb47f93861fe7` (workflow #631), including three-day acceptance and four-day rejection.

## Safety and next work

No production database, roles, Worker, secret, or Hyperdrive was changed. Automatic settlement and publishing were not run.

P1 is not complete. Follow up on the contradictory TDI archive row and missing official results for the 14 staging events; then verify prediction/coupon settlement and cancelled/finished handling. Do not mark the refresh complete based only on archive-source success.
