# Architecture decision: ML v2 only and historical retention

Date: 2026-12-15
Status: Accepted direction; implementation is staged and non-destructive.

## Decisions

1. ML v2 is the sole target production prediction model.
2. Stop measuring, reporting, and presenting head-to-head ML v1 vs ML v2 performance.
3. Preserve ML v2 prediction snapshots, feature snapshots, odds snapshots, model-version metadata, and immutable settlements as durable history. These records are the basis for longitudinal model statistics, calibration, audit, and reproducibility.
4. Retire ML v1 only after its remaining runtime, data, API, workflow, and settlement dependencies have been removed and verified. Do not delete historical records as part of the initial transition.
5. Raw odds-history ticks have a rolling maximum retention of 72 hours. This policy does not apply to durable ML prediction snapshots, first/opening odds, publication-time odds, closing/reference odds required by evaluation, or compact evidence needed for published-tip analytics.
6. Do not delete event identities required by immutable ML v2 predictions or settlements. Event retention must be designed around those durable references.

## Production data observed on 2026-12-15

The current ML monitoring schema contains:
- ML v1: 93 prediction snapshots, 23 settlements.
- ML v2: 117 prediction snapshots, 23 settlements.
- All 117 ML v2 snapshots have a feature snapshot and odds snapshot.
- ML v1 snapshots have feature snapshots but no odds snapshot.
- Tables: `ml_v2_model_registry`, `ml_v2_predictions`, `ml_v2_prediction_settlements`.
- Views: `v_ml_v2_daily_comparison`, `v_ml_v2_weekly_metrics`.

The daily comparison view explicitly pairs the two model families. It is obsolete under this decision and should be removed after confirming no live API/dashboard consumer depends on it. The weekly view groups by model version and can remain as the basis for ML v2-only history.

## Important implementation dependency

The current `src/prediction_v2/monitoring.py` has two responsibilities mixed together:
- it copies legacy `public.predictions` model probabilities into `ml_v2_predictions` as `model_family='ml_v1'` for comparison;
- it also reads confirmed regular results from legacy `public.predictions` and uses them to settle stored ML v2 snapshots.

Therefore, removing the legacy snapshot import is required, but removing the legacy result lookup at the same time would silently stop ML v2 settlements. Keep the result lookup as a temporary result-source adapter until verified TDI/TNS official-result ingestion can settle ML v2 directly. The adapter must not create ML v1 snapshots or metrics.

## Staged migration plan

### Stage A — safe, non-destructive
- Stop publishing and consuming paired ML v1/v2 comparison metrics.
- Keep ML v2 candidate training, inference, immutable snapshot persistence, and ML v2-only weekly metrics.
- Separate result ingestion/settlement from legacy model prediction generation.
- Preserve existing ML v1 historical snapshots temporarily, marked retired or excluded from all ML v2 product statistics; do not delete them yet.
- Keep current ML v2 data and immutable triggers unchanged.

### Stage B — settle ML v2 independently
- Identify the canonical TDI/TNS result ingestion path and its normalized result payload.
- Add an idempotent adapter that inserts immutable ML v2 settlements directly from confirmed official results.
- Verify normal wins, losses, retirement, walkover, cancelled/void, postponed, and corrected results.
- Ensure settlement is independent of whether an ML v1 prediction exists.
- Run a backfill/reconciliation comparison before switching the production settlement source.

### Stage C — retire ML v1
- Remove ML v1 inference and generation from the production pipeline, API, exports, admin UI, reports, tests, and workflows.
- Remove paired-comparison view and obsolete monitoring workflow behavior.
- Keep ML v2 as the only model family accepted for new snapshots.
- Only after a complete dependency and historical-retention review, decide whether legacy ML v1 snapshots/registry entries should be retained as archive or dropped. No deletion is authorized by this decision alone.

### Stage D — 72-hour raw odds retention
- Apply TTL only to `tennis_event_odds_history.observed_at` rows older than 72 hours.
- Before enabling deletion, verify all consumers and persist any durable opening/publication/reference snapshots or compact movement evidence they require.
- Keep `tennis_event_odds_first_update` and odds embedded in immutable ML v2 snapshots.
- Verify the TTL job is idempotent, bounded/batched, observable, and safe under concurrent ingestion.
- Plan vacuum/index maintenance separately; row deletion does not immediately shrink Neon physical storage.

## Guardrails

- No production data deletion or destructive schema migration without a reviewed migration plan and explicit approval.
- Never cascade-delete immutable ML v2 predictions or settlements to satisfy event or odds retention.
- No ML v1 vs ML v2 leaderboard, comparison report, or product-facing performance panel after Stage A.
- ML v2 historical metrics should be computed from ML v2 snapshots and their immutable settlements only.
