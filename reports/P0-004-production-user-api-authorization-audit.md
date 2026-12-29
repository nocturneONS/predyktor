# P0-004 — Production User API authorization audit

**Audit date:** 2026-12-17  
**Scope:** read-only inspection of the production Cloudflare Worker configuration, deployed-version metadata, production Neon role/grant state, and the repository's pre-separation User API implementation.  
**Safety:** no production database, Worker, secret, or observability setting was changed.

## Executive finding

The strongest explanation for production HTTP 500 responses carrying PostgreSQL SQLSTATE `42501` is an authorization mismatch on administrative User API routes.

The production User API Worker has only the `NEON_DATABASE_URL` secret; it does not have `NEON_ADMIN_DATABASE_URL`. Its latest observed production deployment is Worker version 59, deployed 2026-12-15 15:55 UTC. The repository's last observed User API source revision before that deployment (commit `2ae47727438a8f477326c96ca6bb50597c9a3f43`, 15:15 UTC) uses one Neon connection for both ordinary and `/admin/*` routes.

The production login role `predyktor_user_api` has no membership in an Admin API role and lacks several table privileges required by those administrative routes:

| Administrative data surface | Production User API role | Required by the observed route code |
|---|---:|---|
| `public.ml_v2_predictions` | no SELECT | SELECT |
| `public.ml_v2_prediction_settlements` | no SELECT | SELECT |
| `public.prediction_event_locks` | no SELECT | SELECT |
| `public.published_tips` | SELECT only | INSERT / UPDATE |
| `public.published_tip_audit` | no INSERT | INSERT |
| `public.published_tip_settlements` | no SELECT / INSERT | SELECT / INSERT |

These are direct privilege checks against the production database role. They are consistent with PostgreSQL raising `42501` when the affected admin endpoints execute those statements.

## Evidence

### Cloudflare production configuration

- Production Worker: `predyktor-user-api`.
- Latest observed deployment: 2026-12-15 15:55:42 UTC, deployed version number 59.
- The deployed version's bindings include `NEON_DATABASE_URL` as a secret.
- No `NEON_ADMIN_DATABASE_URL` binding is present.
- Worker Observability is disabled; request logs/traces were therefore not available for identifying the exact failing request.

The deployed-version metadata does not expose a source commit SHA. The source commit noted above is the latest observed User API source change before the deployment timestamp, not a cryptographically confirmed build-to-commit mapping.

### Production Neon role and RLS state

The production role inventory contains `predyktor_user_api` as a LOGIN role with `NOINHERIT`, not superuser and without BYPASSRLS. No `predyktor_admin_api` role or dedicated `predyktor_*_ingest` roles were present in the inspected production role inventory.

The production User API role has ordinary profile/settings and published-tip read permissions, plus some legacy permissions. It does not have the Admin API table privileges listed above.

The production `app_private.user_profiles` and `app_private.user_settings` tables have RLS disabled. The User API role has SELECT, INSERT and UPDATE on both, so a missing RLS policy or missing direct profile/settings table grant is not supported as the explanation for the observed 42501.

RLS is also disabled on the inspected provider-ingestion tables (`tennis_event_provider_ids`, `tennis_event_markets`, `tennis_event_outcomes`, `tennis_event_odds_first_update`, `tennis_event_odds_history`, player alias/ID review tables, and admin event review tables). This means the production database has not yet adopted the provider-isolation baseline represented by `20261216_provider_ingestion_roles.sql` and `20261216_provider_ingestion_rls.sql`. The Admin API permission migration explicitly lists the provider RLS migration as a prerequisite; it must not be blindly applied to production before the provider-role/credential rollout has been audited and planned.

### Source-code route mapping

In the pre-separation User API source, the admin routes directly query or write the tables listed above. For example:
- event intelligence routes read ML predictions and settlements;
- tip creation/publishing writes `published_tips` and `published_tip_audit`;
- tip settlement reads and inserts `published_tip_settlements`.

The same source revision selects its SQL connection from `NEON_DATABASE_URL`; it does not switch admin routes to a separate database URL.

### Staging comparison

Staging has a separate `predyktor_admin_api` group role with the corresponding Admin API grants and a staging Worker configuration with a separate Admin DB secret. The ordinary `predyktor_user_api` role is intentionally not granted these administrative table privileges.

The accidental staging-only membership of `predyktor_admin_api` by `predyktor_ingestion_login_test` was removed and verified separately in PR #243. The dedicated provider-ingestion memberships were preserved.

A separate SQL-level staging smoke test was also run using the dedicated test login principals:
- `predyktor_user_api_login_test` successfully executed `sync_user_profile`, inserted its own settings row, and executed `update_user_display_name` inside one transaction that was rolled back.
- `predyktor_admin_login_test` had the expected SELECT/INSERT/UPDATE privileges for the ML prediction, published-tip, audit, and settlement tables listed in the production mismatch.
- The ingestion test login was verified unable to inherit Admin API, call admin merge/review functions, or write the admin audit table.

These are database-level authorization tests. They do not replace authenticated HTTP tests against the staging Worker.

## Confidence and limitations

**High confidence:** the production authorization model is insufficient for the administrative SQL operations listed above. This is a concrete, reproducible privilege mismatch.

**Not proven from telemetry:** which exact production request produced each historical HTTP 500 / SQLSTATE 42501. Worker Observability is disabled, and no historical request log or trace was available. The mismatch is therefore the leading diagnosis, not a claim that every reported 500 has the same cause.

## Additional deployment blocker discovered

The current architecture-v2 User API source calls:
- `app_private.sync_user_profile(uuid,text,text)`
- `app_private.update_user_display_name(uuid,text)`

Those functions exist on staging but were not present in the inspected production schema. The currently deployed production source revision predates the new function-based profile flow and still performs direct profile INSERT/UPDATE. Therefore, deploying the newer User API source to production before applying the profile-function migration would introduce a separate failure (missing function, SQLSTATE `42883`), even though it is not the best explanation for the currently deployed version's 42501.

## Safe remediation sequence

1. Keep production unchanged until a production migration and rollback plan are reviewed.
2. Inventory the actual production connection roles used by every provider Worker and pipeline; no dedicated ingestion roles were found in the inspected role inventory.
3. Design and test the provider-role/RLS rollout first, including its effect on existing ingestion credentials. Do not apply the provider RLS migration until those credentials and grants are mapped.
4. Provision the NOLOGIN `predyktor_admin_api` privilege group in production.
5. Apply the reviewed Admin API grants/policies from `20261216_admin_api_db_permissions.sql` only after its provider-RLS prerequisite is satisfied.
6. Provision a dedicated LOGIN principal inheriting `predyktor_admin_api`; do not reuse the ordinary User API role or an ingestion role.
7. Set the resulting connection string as the production Worker secret `NEON_ADMIN_DATABASE_URL` through an approved secret-provisioning process. Never put the secret in source control or logs.
8. Apply and verify `20261217_user_api_profile_write_functions.sql` before deploying the current profile-function User API source.
9. Deploy the new Worker only after the role, migration, secret, and staging-to-production preflight checks pass.
10. Run authenticated smoke tests for `/me`, `/settings`, admin event intelligence, tip creation, publication, and settlement.
11. Only then enable narrowly scoped production observability with redaction-safe logging, if separately approved.

## Explicit non-actions

- No production role or grant was changed.
- No production migration was applied.
- No Cloudflare production secret or Worker was changed.
- Observability was not enabled.
