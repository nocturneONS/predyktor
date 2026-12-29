# P0-D: production User API authorization remediation (42501)

## Finding and confidence

Read-only production checks confirm that the deployed `predyktor-user-api` is missing database privileges required by current application routes. The production principal lacks SELECT on `ml_v2_predictions`, `ml_v2_prediction_settlements`, and `prediction_event_locks`; it has SELECT but no INSERT/UPDATE on `published_tips`; it lacks INSERT on `published_tip_audit`; and it lacks SELECT/INSERT on `published_tip_settlements`. These mismatches are sufficient to produce PostgreSQL SQLSTATE 42501 when affected paths execute.

The precise historical request that raised 42501 cannot be attributed: production Worker logs/traces were disabled. Treat the privilege mismatch as confirmed and the request-level root cause as unproven until an authenticated reproduction is available.

Production also lacks `predyktor_admin_api`, `predyktor_admin_api_login_prod`, and the two profile write functions expected by the current source. The deployed Worker predates the source split between ordinary User API and Admin API database connections. Do not repair this by granting admin table access directly to `predyktor_user_api`.

## Staging verification

On isolated staging branch `user-api-staging-isolated-2026-12-16`, applied the existing profile-function migration. As `predyktor_user_api_login_test`, invoked `app_private.sync_user_profile` and checked EXECUTE privileges for both profile functions. Both checks passed; the synthetic row was rolled back to a savepoint. This verifies the narrowly scoped profile-write path, not production authentication or all User API routes.

The staging role split already demonstrated that ordinary User API cannot access admin group permissions or the ML/admin write tables while a dedicated admin test login can access its explicitly granted scope.

## Production migration sequence (gated)

1. Merge/review P0-B staging isolation and P0-C design first.
2. Before production changes, take a fresh Neon snapshot and verify a restore branch; protect the production branch and rehearse all SQL on that restore.
3. Apply the P0-C provider role/RLS migration and verify each provider and Admin policy.
4. Through Neon API create `predyktor_admin_api_login_prod` with a rotated secret, safe role flags, and no direct grants. Set `predyktor_admin_api` as its only group membership using the companion migration `20261218_user_api_admin_login_membership.sql`.
5. Apply `20261216_admin_api_db_permissions.sql` after provider RLS. Apply `20261217_user_api_profile_write_functions.sql` for ordinary User API profile updates.
6. Configure Cloudflare secret `NEON_ADMIN_DATABASE_URL` only on the Admin-capable Worker. Keep `NEON_DATABASE_URL` on the ordinary User API login. Confirm secret presence without printing values.
7. Deploy the reviewed Worker code only after connection identity checks, staging-equivalent endpoint tests, and an authenticated admin test account/token are ready.
8. Verify ordinary and admin routes independently, inspect SQLSTATE-only/redacted observability, check no unintended 42501, and document rollback steps.

## Operational gate

This change affects production database authorization and Worker credentials. The plan requires a restore drill, production-equivalent rehearsal, and separate rollout approval. This PR only records the remediation and migration; it does not apply production SQL, create a production password, change Cloudflare secrets, or deploy a Worker.

## Observability

Before enabling request logs, implement redaction-safe structured events that record route class, failure stage, SQLSTATE, and request correlation ID; never record tokens, email, SQL parameters, or database URLs. Production logs/traces are currently disabled, so there is no historical request evidence to recover.

## Production rollout (2026-12-18, 00:05–00:40 Warsaw)
1. Rehearsal on a production restore (`rehearsal-p0c-prod-roles-2026-12-17`): Admin API grants, admin function separation, active-admin guard, User API core permissions, profile write functions, admin login membership, least privilege and role lockdown; 11/11 checks passed.
2. Findings fixed in this PR: `predyktor_user_api_test` exists only on staging (profile-function grant and role lockdown would fail on production); the admin-login migration must not ALTER SUPERUSER-class attributes as `neondb_owner`.
3. Production phase A (old Worker still compatible): Admin API grants and RLS read policies, admin function separation, active-admin guard, core permissions, `app_private.sync_user_profile` / `update_user_display_name`, `predyktor_admin_api_login_prod` (one membership, SET FALSE).
4. Worker secret `NEON_ADMIN_DATABASE_URL` set; User API deployed from `architecture-v2` (version `4ecc22f1`). Health 200; unauthenticated `/me` rejected. Admin login credentials verified through a temporary Hyperdrive connection check (deleted).
5. Production phase B: User API least privilege and role lockdown; 6/6 checks (core reads, profile function, direct profile writes denied, ML denied; admin reads the former 42501 tables and can write tips/audit/settlements).

**Rollback:** deploy User API version `92466e2a` (v59) and re-grant `INSERT, UPDATE ON app_private.user_profiles, app_private.user_settings` plus the provider-table SELECTs to `predyktor_user_api` (v59 writes profiles directly and runs admin routes on the user connection).

**Not verified:** authenticated end-to-end requests (no user/admin token available to this session). Retired legacy routes (`/stats`, `/coupons`, `/leaderboard`) now return 404; the only callers are in `predyktor-www/src/app.js`, which `index.html` does not load.
