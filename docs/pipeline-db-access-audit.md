# Pipeline database access audit — Stage 1

Date: 2026-12-16  
Branch: Neon `stage1-role-tests-2026-12-16` (`br-old-voice-bhl9jzbd`)  
Code ref: `architecture-v2`

This audit covers the ML monitoring pipeline, the main results/prediction pipeline and the Cloudflare odds snapshot publisher. All role and SQL tests below were performed on the isolated Neon test branch. No production role, Worker binding or production data was changed.

## Role principals

Prepared NOLOGIN/NOINHERIT role groups:

- `predyktor_ml_pipeline`
- `predyktor_results_pipeline`
- `predyktor_snapshot_publisher`

Each role was verified as NOLOGIN, NOINHERIT, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOREPLICATION and NOBYPASSRLS. Test login users were granted temporary membership only on the isolated branch to exercise `SET ROLE`.

Migration: `migrations/20261216_pipeline_role_principals.sql`.

## ML monitoring pipeline

Source: `src/prediction_v2/monitoring.py`, called by `.github/workflows/ml-v2-monitoring.yml`.

Required access:

- SELECT: legacy `predictions`, `tennis_events`, `tennis_players`, `tennis_event_provider_ids`, `tennis_player_provider_ids`.
- SELECT/INSERT: `ml_v2_model_registry`. SELECT is required by the `ml_v2_validate_prediction_insert()` trigger when validating each new prediction.
- SELECT/INSERT: `ml_v2_predictions`.
- INSERT only: `ml_v2_prediction_settlements`.
- USAGE only on the two ML prediction/settlement identity sequences.

No UPDATE or DELETE is granted on ML prediction or settlement tables. The ML role cannot INSERT into legacy `predictions`.

RLS SELECT policies were added for provider mappings and player-provider IDs because those tables are protected by provider RLS.

Migration: `migrations/20261216_ml_pipeline_db_permissions.sql`.

Isolated role test:
- Read access to the legacy/source tables and existing ML registry/predictions succeeded.
- A temporary registry row, ML prediction row and settlement row were inserted successfully under `predyktor_ml_pipeline`; the whole transaction was rolled back.
- No ML UPDATE privilege is granted.
- The trigger dependency on registry SELECT was found by a failed first test and then explicitly granted; the corrected insert/settlement test passed.

## Main results and prediction pipeline

Sources: `src/pipeline.py`, `src/neon_events.py`, `src/results_archive.py`, `src/settlement.py`, `src/user_coupons.py`, `src/strategy_ledger.py`, `src/match_intelligence.py`.

Required access:

- Read all canonical events, players, provider mappings, player aliases/provider IDs, markets, outcomes and odds history/first-odds rows.
- Create predictions and event locks using column-level INSERT.
- Update only result/settlement columns on `predictions`; model probabilities and original fixture identity are not updateable.
- Update only `status`, `metadata`, `updated_at` on canonical events when attaching official result metadata.
- Maintain `prediction_runs` with INSERT(`status`), SELECT(`id`) for RETURNING/WHERE, and UPDATE only on `status`, `finished_at`, `metrics`, `error`.
- Maintain pending archive identity suggestions in `prediction_archive_identity_reviews`.
- Insert settlement audit rows.
- Process the existing Zeus strategy ledger and read the published strategy picks used by export.
- Continue settling legacy user coupons while that code remains active: SELECT only the columns needed from `app_private.user_coupon_legs` and `user_coupons`, and UPDATE only result/payout columns. No coupon INSERT or DELETE is granted.

### Prediction cleanup boundary

The old Python cleanup selected IDs and issued a direct table-wide DELETE against `predictions`. A compromised pipeline credential with that grant could delete arbitrary prediction history.

The code now calls `public.cleanup_expired_predictions_for_pipeline()`. The SECURITY DEFINER function:
- accepts calls only from the `predyktor_results_pipeline` role;
- preserves the existing 14-day unresolved and 30-day void expiry rules;
- deletes only rows matching those expiry predicates;
- is the only cleanup path granted to this role.

The results role has no direct DELETE privilege on `predictions`. A test invocation of the guarded cleanup ran inside a rollback-only test block; direct DELETE was separately denied.

Migration: `migrations/20261216_results_pipeline_db_permissions.sql`.

RLS SELECT policies were added for provider mapping, market, outcome, odds and player identity source tables so the role can read across providers without receiving any provider write privilege.

Isolated role tests:
- Full cross-provider read queries succeeded under the role.
- A synthetic pipeline transaction successfully exercised prediction insert, prediction-event lock insert/update, prediction settlement update, settlement audit insert, strategy decision/pick writes, prediction-run insert/update, canonical event metadata update and archive identity review upsert. The entire transaction was rolled back.
- Column-level restrictions were verified: no direct DELETE on predictions, no update to model probabilities, no update to event surface/player IDs, no update to archive review status/actor, no update to coupon odds/stakes, and no coupon deletion.
- The guarded cleanup function was executable; direct DELETE returned permission denied.

## Odds snapshot publisher

Source: `workers/odds-orchestrator/batch-workflow.ts`.

The Worker reads the canonical odds catalogue from:
- `tennis_events`
- `tennis_players`
- `tennis_event_provider_ids`
- `tennis_event_markets`
- `tennis_event_outcomes`
- `tennis_event_odds_first_update`
- `tennis_event_odds_history`

The role is SELECT-only. It does not need access to `published_tips`, prediction tables, user data or sequences. RLS SELECT policies permit a complete cross-provider catalogue.

Migration: `migrations/20261216_snapshot_publisher_db_permissions.sql`.

Isolated role test:
- SELECT counts across all seven required tables succeeded, including provider-owned RLS tables.
- INSERT/UPDATE/DELETE privileges were absent.
- Access to `published_tips` was absent.

## Rollout gates

1. These role groups and grants are prepared and validated only on the isolated role-test branch.
2. Production role creation and grants have not been applied.
3. No ML, results or snapshot Worker/Actions secret has been changed.
4. Production Worker and GitHub Actions credentials still use the existing owner-backed connection paths.
5. Provision separate role credentials and bindings only through an approved secure path, then run end-to-end staging workflows before production cutover.

## Credential activation model

The three pipeline role principals remain NOLOGIN until credentials are provisioned. The current guarded-function and RLS role checks expect the Worker/Action to authenticate as the exact role name (for example `predyktor_results_pipeline`), not as an unrelated login role that merely inherits membership. When the secure credential path is ready, enable LOGIN and set the secret on the exact role principal; do not introduce a separate member-login role without updating and retesting the role checks.
