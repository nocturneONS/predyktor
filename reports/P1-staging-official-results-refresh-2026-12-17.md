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

The refresh command itself does not settle predictions or coupons. A separate staging settlement pass was subsequently run; its final prediction and coupon counts are recorded in the follow-up audit below.

## Code change

PR #254 keeps `scripts/archive_atp_results_tns.py` and the normal pipeline's default fallback. Only `scripts/refresh_event_results.py` calls `archive_recent_results(..., include_tns_fallback=False)`; TDI remains the primary ATP/Challenger source for this isolated staging refresh. Official settlement unit tests passed on commit `6732545b9988374e81ecb6a187dcb47f93861fe7` (workflow #631), including three-day acceptance and four-day rejection.

## Safety and next work

No production database, roles, Worker, secret, or Hyperdrive was changed. Automatic settlement and publishing were not run.

P1 is not complete. Follow up on the contradictory TDI archive row and missing official results for the 14 staging events; then verify prediction/coupon settlement and cancelled/finished handling. Do not mark the refresh complete based only on archive-source success.

## Follow-up audit and regression guard — 2026-12-17 22:00 CET

A read-only Neon audit of staging branch `br-green-river-bhcbm40k` confirmed these prediction totals:

| Status | Result type | Rows |
|---|---|---:|
| settled | regular | 259 |
| void | cancelled | 5 |
| void | retirement | 7 |
| void | walkover | 1 |
| unresolved | — | 1 |

The staging `app_private.user_coupon_legs` table currently contains zero rows, so no coupon leg was affected by this refresh.

The single unresolved prediction is event `711065b8-d26d-4a95-840f-922c912e8a5a`, Lorenzo Joaquin Rodriguez vs Guillen Meza Alvaro. Its source payload contains only one set (`4-6`), while the prediction is best-of-three. Settlement correctly leaves prediction 282 unresolved with `official_score_incomplete`. However, the event reconciliation path had attached this one-set row as a regular result and marked the event `finished`, which is inconsistent with the prediction settlement guard and prematurely resolves the event-review metadata.

**Regression fixed in PR #254 head (commit `e68662466c9da965445d2976a39d93f794f34542`):**
- `_archive_event_result_payload` now requires a regular result to satisfy `completed_score` for the event's `best_of` before it can be attached or mark the event finished.
- Event reconciliation reads `best_of` from associated predictions, defaulting to BO3 and BO5 for Next Gen when no prediction exists.
- Added a regression test proving a one-set 4-6 row cannot finish a BO3 event.
- Official settlement CI run #649 (`50158632639`) passed, including TypeScript validation, Python compile, all unit tests and the source smoke step.

The current staging record is not rewritten automatically by this code change. It remains a single, explicitly identified inconsistent staging event requiring a separately guarded repair after confirming the source's final status. Do not settle prediction 282 from the one-set row.

## Remaining P1 gates

1. Recheck the Rodriguez–Guillen Meza fixture against a complete official source result. As of this audit, the available public score feeds still list the fixture as scheduled/upcoming or do not expose a completed score; the TDI one-set row is insufficient evidence of a completed BO3 result.
2. Run the existing `Refresh isolated staging event results` workflow on branch `fix/staging-official-results-refresh`, with `confirm_staging_refresh=true`, `STAGING_RESULTS_REFRESH_ENABLED=true`, the expected branch ID and only the isolated staging URL. The push-triggered workflow run #30 (`50154251797`) was correctly **skipped**; it is not evidence that the staging refresh ran. The connected GitHub action set does not expose a workflow-dispatch operation in this session.
3. After the manual dispatch, verify source errors are empty, duplicate source IDs are absent, regular results meet best-of completion, official cancellations remain separate and source-linked, and event/prediction/coupon statuses agree.
4. Perform a guarded correction of the one stale staging event metadata record only after the official source has been checked; preserve an audit trail. No production data or resources are involved.
5. P1 remains PARTIAL until the workflow is rerun against the withdrawal-file loader and the staging data consistency checks pass.
