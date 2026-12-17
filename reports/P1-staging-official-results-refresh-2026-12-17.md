# P1 staging official-results refresh — 2026-12-17

## Status

PARTIAL — staging connectivity and branch guard are valid. TDI and WTA archive refreshes work. TNS previously worked and supplied one unique ATP result, so its code is retained. The isolated staging refresh now skips TNS; the normal pipeline keeps the default TNS fallback enabled.

The latest staging run still reports partial because no new official result could be attached to 14 eligible events. This is separate from TNS availability and needs a data reconciliation follow-up. Settlement was not run by this staging refresh command.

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
- Events checked: 14; newly attached: 0; ambiguous: 0.
- The job remained partial with `eligible_events_checked_but_no_official_results_attached`.
- Read-only SQL showed 14 eligible events still without result metadata.
- Compared those events with the annual archive. This row's provider is `ATP`, not TDI. One exact pair/date match exists for Kicker Nicolas vs Gomez Federico Agustin on 2026-12-06, but the row is internally inconsistent: winner is player B while `sets_a=2, sets_b=0` and score `7-5 7-5` indicate player A won. The settlement matcher correctly rejects it. Other checked events had no exact pair/date row in the archive; no result was written for them.
- No new duplicate attachments or cancelled outcomes were created.

The refresh command does not settle predictions or coupons; this remains a separate verification step.

## Code change

PR #254 keeps `scripts/archive_atp_results_tns.py` and the normal pipeline's default fallback. Only `scripts/refresh_event_results.py` calls `archive_recent_results(..., include_tns_fallback=False)`; TDI remains the primary ATP/Challenger source for this isolated staging refresh. Official settlement unit tests passed on commit `863324ed28df6f1bcc0a1794b65974023cf8f35d`.

## Safety and next work

No production database, roles, Worker, secret, or Hyperdrive was changed. Automatic settlement and publishing were not run.

P1 is not complete. Follow up on the contradictory TDI archive row and missing official results for the 14 staging events; then verify prediction/coupon settlement and cancelled/finished handling. Do not mark the refresh complete based only on archive-source success.
