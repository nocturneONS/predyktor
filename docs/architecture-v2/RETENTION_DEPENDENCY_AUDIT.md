# Initial Audit Addendum — Retention and Dependency Checks

Date: 2026-12-15
Database inspection: read-only production queries.

## Confirmed exact counts

- `public.zeus_strategy_decisions`: 69 rows.
- `public.zeus_strategy_picks`: 120 rows.
- `public.tennis_events`: 387 rows.
- `public.tennis_event_odds_history`: 78,736 rows.
- `public.tennis_event_outcomes`: 43,734 rows.
- `app_private.user_favorites`: 0 rows.
- `app_private.user_coupons`: 0 rows.
- `app_private.user_coupon_legs`: 0 rows.
- `app_private.user_saved_predictions`: 0 rows.

Odds history uses `observed_at` (timestamptz), not `updated_at`.
At audit time:
- 49,007 rows were within the last 72 hours.
- 29,729 rows were older than 72 hours.
- oldest observed_at: 2026-12-06T12:43:40.065Z.
- newest observed_at: 2026-12-15T12:18:42.336Z.

These are raw row counts, not a measured post-vacuum disk-reclamation estimate. Deleting rows will create dead tuples; table/index space reclamation and vacuum strategy must be planned separately. Do not promise immediate physical DB size reduction from DELETE alone.

## Critical event retention dependency

The existing `.github/workflows/neon-event-retention.yml` deletes `public.tennis_events` older than 72h by `created_at`. However, current foreign keys referencing `public.tennis_events` include:
- `ml_v2_predictions.event_id` → `tennis_events(id)` ON DELETE RESTRICT.
- `app_private.user_coupon_legs.event_id` → `tennis_events(id)` ON DELETE RESTRICT.
- `admin_event_match_reviews.decision_event_id` → `tennis_events(id)` (default NO ACTION).
- `tennis_event_provider_ids.event_id` → `tennis_events(id)` ON DELETE CASCADE.
- `prediction_archive_identity_reviews.event_id` → `tennis_events(id)` ON DELETE CASCADE.

Therefore, the daily event cleanup may fail if expired events are still referenced by ML v2 predictions, coupon legs or admin review decisions. The workflow currently runs its DELETE in a transaction; a blocked delete rolls back the transaction. This needs immediate investigation, but do not alter the production workflow until a safe event-retention policy is designed.

Potential target design: retain canonical event identity for as long as durable prediction/model settlement records reference it, or introduce a stable event identity/archive boundary. Avoid weakening FK constraints or cascading deletion of immutable ML evaluation data merely to make cleanup pass.

## Zeus dependencies

Foreign-key inspection found:
- `zeus_strategy_decisions.prediction_id` references `predictions(id)` ON DELETE CASCADE.
- No foreign keys reference either Zeus table.
- Zeus tables have 69 decisions and 120 picks.

No FK child tables were found referencing Zeus tables, but this does not prove no SQL function, view, API, Worker, static export or frontend depends on them. Zeus retirement still requires code-reference and object dependency checks. Keep model predictions and their settlements intact.

## Odds-history deletion dependencies

- `tennis_event_odds_history.outcome_id` references `tennis_event_outcomes(id)` ON DELETE CASCADE.
- `tennis_event_odds_first_update.outcome_id` references `tennis_event_outcomes(id)` ON DELETE CASCADE.
- Trigger `tennis_event_outcomes_capture_first_update` calls `capture_first_tennis_odds_update()` after outcome updates.
- The odds-history schema uses `observed_at`.
- The public API currently returns a `history` array for each outcome and the frontend uses movement/history rendering.
- The durable first-update table is separate and must not be truncated as part of raw-history TTL.

Before adding a rolling 72h delete on `tennis_event_odds_history.observed_at`, inspect:
1. all SQL views/functions referencing the history table;
2. Worker snapshot builders and API response logic;
3. Value and Dropping Odds qualification and confirmation logic;
4. publication-time and closing-price capture;
5. provider ingestion idempotency and indexes;
6. how first-update records remain valid if raw ticks are deleted.

A compact immutable event record may be needed for detected Dropping Odds signals and for tip publication/closing prices. The exact design is still open.

## SQL objects discovered

Current non-system functions include:
- player identity and event merge/admin routines;
- first odds capture and keep-first history snapshot;
- ML v2 immutable mutation and settlement validation;
- user coupon snapshot immutability.

Triggers exist for:
- user coupon and coupon-leg immutability;
- Betfan first odds snapshot;
- ML v2 prediction and settlement immutability/validation;
- first update capture on outcome update.

These protections reinforce that user coupon removal and ML v2 retention require careful dependency handling.

## Immediate remediation priority

1. Inspect latest executions and logs of `neon-event-retention.yml` to determine whether the 72h event deletion is already failing due to RESTRICT references.
2. Build an event lifecycle/retention design compatible with immutable ML predictions and settlements.
3. Build the raw odds-history 72h TTL design separately from event retention.
4. Preserve first odds, tip publication snapshots, required closing/reference odds and Dropping Odds signal facts.
5. Continue Zeus callsite audit and prepare an additive/decommission plan; no drops yet.

No production modifications were made by these checks.
