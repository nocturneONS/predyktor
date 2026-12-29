# Stage 1 — Database role separation

Status: implementation in progress. This document records the verified privilege boundary and the safe rollout order. It does not authorize production credential changes or privilege revocations.

## Current production state (2026-12-16)

- Production Neon project: `billowing-breeze-37306871`, branch `br-broad-poetry-bht3ehzc`.
- Live database roles: `neondb_owner` and `predyktor_user_api`.
- Provider Workers (STS, Betfan, eFortuna, LVBet, Superbet, Betclic) still share the production Hyperdrive connection that authenticates as `neondb_owner`.
- Production User API still uses `predyktor_user_api` for both user and admin paths. The `architecture-v2` Worker code separates these paths using `NEON_ADMIN_DATABASE_URL`, but that version has not been deployed to production.
- Staging User API now uses the dedicated isolated Neon branch `br-green-river-bhcbm40k`; `STAGING_DATABASE_ISOLATED=true` is set in the live Worker and in `wrangler.user-api.staging.toml`. The user confirmed both Worker database secrets point to that branch, and the two dedicated login roles were independently tested there. The admin console is connected to the staging API and displays data from the staging database.

## Verified User API privileges

The production `predyktor_user_api` role has the minimum grants required for profile synchronization, settings, entitlements, published-tip reads and Like/Unlike reactions:

- `app_private.user_profiles`: SELECT, INSERT, UPDATE
- `app_private.user_settings`: SELECT, INSERT, UPDATE
- `app_private.user_entitlements`: SELECT
- `public.published_tips`: SELECT
- `app_private.published_tip_reactions`: SELECT, INSERT, DELETE

However, the same role still has additional grants for legacy routes and older admin functionality, including favorites, saved predictions, player identity tables, event identity review tables and audit insertion. These grants must not be revoked until the deployed Worker no longer relies on them and an authenticated regression test passes.

## Required separation

### User API role

Retain only privileges used by the user-facing routes after legacy routes are retired or deliberately retained:

- profile synchronization and profile/settings self-service;
- entitlement reads;
- published tip and match/player read access;
- reaction read/insert/delete.

The `architecture-v2` Worker has retired `/favorites`, `/saved-predictions`, `/coupons`, `/stats`, and `/leaderboard`; each returns 404 before creating a Neon client. `workers/user-api/legacy-routes-retired.test.ts` covers supported methods. The product surface remains published tips and Like/Unlike only.

### Admin API role

Use a separate connection exclusively for authenticated admin routes. The `architecture-v2` implementation already:

1. authenticates the Supabase user;
2. loads the profile through the user connection;
3. requires `role='admin'` and `status='active'`;
4. returns 503 when `NEON_ADMIN_DATABASE_URL` is absent;
5. routes admin SQL through the separate admin connection, without fallback.

The admin role must receive explicit table-level privileges for the operations in the current admin routes, plus EXECUTE on the required guarded admin functions. It must not be a database owner, superuser, role creator, or RLS-bypass role. Do not grant broad write access to every table in `public` or `app_private`.

### Provider ingestion roles

Each provider should authenticate as a dedicated least-privilege role, not `neondb_owner`. Permissions must be based on the provider worker's actual SQL writes and limited to required market/outcome/odds/review/player-identity tables and sequences. Provider roles receive SELECT-only access to event mappings; all mapping, canonical event creation and canonical metadata writes go through role-guarded SECURITY DEFINER functions. Do not assign schema-wide read_write access.

### ML, results and snapshot roles

Keep these roles separate from provider ingestion, User API and admin access. The current isolated-branch audit now covers the exact ML monitoring, main results/prediction and odds snapshot publisher SQL paths. Prepared grants are in `migrations/20261216_ml_pipeline_db_permissions.sql`, `migrations/20261216_results_pipeline_db_permissions.sql` and `migrations/20261216_snapshot_publisher_db_permissions.sql`. Production credentials and bindings remain unchanged.

## Verified security hardening

The following production SECURITY DEFINER functions now check both administrator role and active status:

- `admin_merge_player_archive_scope_collision(text, uuid)`
- `admin_merge_tennis_events(uuid, uuid, uuid)`
- `admin_merge_tennis_events_by_identity(uuid, uuid, uuid)`
- `admin_merge_player_into_archive_owner(uuid, text, uuid)` (previously hardened with a guarded wrapper)
- `admin_resolve_event_match_review(bigint, uuid, uuid, text, text, uuid, text)`
- `admin_update_event_match_review(bigint, text, text, text, uuid, text)

On the test branch, suspended admin actors were rejected. Active-admin test calls reached downstream validation without performing a merge. Non-admin calls were rejected. Test profiles were cleaned up.

Read-only SECURITY DEFINER helpers such as `tennis_player_has_archive_identity` and `tennis_player_matches_observed_abbreviation` remain under review; do not revoke their EXECUTE grants until all view, function and application dependencies have been checked.

A test-branch-only role-separation exercise confirmed that the six admin functions can be removed from `predyktor_user_api` and granted to the separate admin group role. The privilege check returned `false` for User API and `true` for the admin role. The exact production migration was also applied successfully on the isolated Neon test branch using a NOLOGIN `predyktor_admin_api` role. Post-checks confirmed that User API cannot execute any of the six admin functions, the admin role can execute the six guarded wrappers, and neither role can execute the unchecked archive-merge implementation. The Admin API role now has an audited 25-table/function/sequence grant set in `migrations/20261216_admin_api_db_permissions.sql`, applied and tested on the isolated role-test branch. Production grants and Worker cutover remain pending. No equivalent revocation has been applied on production. The production migration is staged at `migrations/20261216_admin_function_exec_role_separation.sql` and must run only after the dedicated admin role exists, has its complete explicit table grants, and the production Worker is switched to the separate admin connection.

## Safe rollout sequence

1. Confirm the staging Auth project URL/redirect allowlist and create a dedicated staging admin test user. Never copy production Auth users to staging.
2. Completed for staging: provisioned the isolated Neon branch and dedicated user/admin login roles, configured both Worker secrets through the Cloudflare dashboard, verified the branch/roles with direct connection tests, and enabled `STAGING_DATABASE_ISOLATED=true`. The staging deploy config must retain this value.
3. Exercise authenticated staging user/admin flows, including profile sync, settings, published tips, Like/Unlike, admin tip operations, user management and review workflows.
4. Provision and test dedicated production admin and provider roles with explicit grants. Do not switch production secrets until each role's access matrix and workflow tests pass.
5. Deploy the Worker version that uses the separate admin connection and verify production admin operations.
6. Only then revoke legacy/admin write grants from `predyktor_user_api` and replace provider `neondb_owner` credentials with dedicated roles.
7. Verify all production Workers and workflows, then record the Stage 1 DoD.

## Staging Auth health check (2026-12-16)

The dedicated Supabase project `predyktor-auth-staging` reports `ACTIVE_HEALTHY`. Supabase security, performance and health checks completed with no warning-level findings. This confirms project/database health only; it does not confirm the Auth Site URL, redirect allowlist or test admin account, which remain pending.

## Provider Worker audit (2026-12-16)

A live audit of the six production provider Worker bundles and Cloudflare settings confirmed that STS, Betfan, eFortuna, LVBet, Superbet and Betclic all use the same Hyperdrive config ID `16702b5fd9fa453693895cdb3b3e0a29`. The config was previously confirmed to authenticate to production Neon as `neondb_owner`. Their SQL bundles perform provider writes to event mappings, markets, outcomes, odds and an ingestion review queue; STS/eFortuna additionally write player aliases, provider player IDs and player identity reviews. All six share canonical `tennis_events` and `tennis_players` tables.

This means separate provider DB roles require six separate credential/Hyperdrive boundaries, not only grants. Provider-scoped RLS is needed on provider-owned rows. On `architecture-v2`, direct writes to canonical `tennis_events` and `tennis_event_provider_ids` have been removed from the six provider sync modules and canonical resolver. They now use guarded functions: `create_provider_canonical_event`, `upsert_provider_event_mapping`, and `update_provider_event_metadata`. STS/eFortuna use `merge_exact_name_player_duplicates_for_provider`. The isolated role-test branch validates these functions and the RLS boundaries. Production migrations are staged but not executed, and the production Workers still use the owner connection.

Detailed bundle-by-bundle table references and the proposed access model are in `docs/provider-worker-db-access-audit.md`. Production Worker bindings and production data were not changed. The only production database change in this continuation was revoking PUBLIC EXECUTE from the exact-name merge function while retaining the existing `neondb_owner` execution path.

## Provider RLS prototype (2026-12-16)

On the isolated `stage1-role-tests-2026-12-16` branch, six `*_ingest_test` NOLOGIN roles were created and provider-scoped RLS enabled on ten provider-owned tables (event mapping, markets, outcomes, odds, review queue/history, player aliases/provider IDs/identity review). All six passed own-provider write chains and were denied cross-provider writes. Provider mapping table is SELECT-only; guarded mapping upsert validates player pair, Warsaw date, provider collisions and re-home conditions. Direct canonical event INSERT/UPDATE is denied; guarded event creation and metadata functions passed own-provider tests, rejected cross-provider event updates and rejected cross-day changes to shared events. Market and review queue reads were limited to own provider; cross-provider SELECT remains on mapping and identity lookup rows where resolution needs it. STS/eFortuna passed player identity writes under own provider and were denied cross-provider alias writes. The unchecked exact-name merge function was denied to all six roles; a new provider-scoped SECURITY DEFINER wrapper was tested, including a real synthetic merge that was rolled back and cleaned up. See `docs/provider-rls-prototype-test-results.md` and `docs/provider-worker-db-access-audit.md`.

This is test-branch evidence only. Production roles, production RLS, and provider Worker Hyperdrive bindings have not been cut over. On `architecture-v2`, all six provider sync modules now use guarded DB functions for event mapping, event creation and canonical metadata updates. `canonical-event-db.ts` no longer directly inserts/updates `tennis_events` or directly updates provider mappings. The production migrations are prepared but not deployed. CI validation and end-to-end staging ingestion remain pending.

## Admin API access audit (2026-12-16)

The Admin API role is prepared as NOLOGIN/NOINHERIT. The isolated test branch applied `admin_api_db_permissions.sql`; table grants matched the audited 25-table surface, RLS read/write policies passed, direct provider-mapping writes remained denied, and test updates were rolled back. Only four directly invoked admin functions are granted to the role; internal SECURITY DEFINER dependencies remain owner-only. Details: `docs/admin-api-db-access-audit.md`.

The production Admin API Worker has not yet been deployed with `NEON_ADMIN_DATABASE_URL`. The User API still performs the admin authorization/profile lookup first; the separate Admin API connection must be securely provisioned and tested before `admin_function_exec_role_separation.sql` is applied in production.

## Current blockers

- Resolved: database connection secrets were entered directly in the Cloudflare dashboard by the user. Their values remain hidden and are not copied into GitHub or chat.
- The connected Supabase integration exposes project/database operations but not the Auth URL Configuration controls needed to update Site URL and redirect allowlist. Configure these in the Supabase dashboard for the staging project.
- Remaining Stage 1 gate: finish authenticated runtime regression checks for the admin queues and representative read/write operations on staging. Production remains unchanged.


### Provider mapping compatibility follow-up (2026-12-16)

A migration-guard mismatch was found: the shared resolver emits `provider_id` as a valid mapping method, but the SQL allowlist did not include it. The guard migration was corrected to accept that method without relaxing the provider-role or player-pair/date checks. On the isolated role-test branch, `provider_id` mapping upsert passed separately under STS, Betfan, eFortuna, LVBet, Superbet and Betclic test roles. All six operations used each role's own existing mapping and were rolled back. Details are recorded in `docs/provider-rls-prototype-test-results.md` and `docs/provider-worker-db-access-audit.md`.


## ML, results and snapshot pipeline role audit (2026-12-16)

Three separate NOLOGIN/NOINHERIT role principals were created and validated on the isolated role-test branch: `predyktor_ml_pipeline`, `predyktor_results_pipeline` and `predyktor_snapshot_publisher`. All three were verified NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOREPLICATION and NOBYPASSRLS.

- ML: SELECT/INSERT only on the monitoring registry and ML prediction tables, SELECT on the legacy/source inputs, INSERT-only settlements and only the required sequences. The insert trigger's registry SELECT dependency was caught and tested. A synthetic registry/prediction/settlement transaction passed and was rolled back.
- Results: exact source reads, column-level prediction/event/run/identity/coupon/strategy writes, and no direct DELETE on `predictions`. A guarded SECURITY DEFINER cleanup function enforces the existing expiry predicate and is the only cleanup permission. Direct DELETE was denied. A synthetic pipeline transaction covering predictions, event locks, settlements, strategy rows, run audit and identity review passed and was rolled back.
- Snapshot publisher: SELECT-only on the seven tables used by `workers/odds-orchestrator/batch-workflow.ts`; it cannot write odds/events or read published tips/user data. Cross-provider RLS reads passed.

Detailed table/column grants and test outcomes: `docs/pipeline-db-access-audit.md`.

These migrations and roles are prepared for production but have not been applied there. ML GitHub Actions, results pipeline and snapshot Worker still use the existing owner-backed connection paths. Credential provisioning and end-to-end staging tests remain rollout gates.


## User API legacy-route retirement and privilege boundary (2026-12-16)

The `architecture-v2` Worker now retires the legacy user routes `/favorites`, `/saved-predictions`, `/coupons`, `/stats` and `/leaderboard`. A dedicated Vitest suite checks the supported methods and confirms that every retired route returns 404 without constructing a Neon client.

A new idempotent migration, `migrations/20261216_user_api_least_privilege.sql`, defines the final ordinary User API grant boundary: profile/settings self-service, entitlement reads, published-tip/event/player display reads, and Like/Unlike reaction operations. It revokes access to retired favorites/coupons, legacy prediction and admin/review tables, canonical player writes, and the admin-only player identity helper functions. The surname normalization helper is explicitly revoked from PUBLIC/User API and granted to the separate Admin API role.

On the isolated role-test branch:
- the actual login principal `predyktor_user_api_login_test` exercised profile insert/upsert, settings insert/upsert/update and reads through its `predyktor_user_api_test` role; the synthetic transaction was rolled back and zero test rows remained;
- legacy favorites, coupons and predictions reads were denied;
- admin review reads and player alias/canonical player writes were denied;
- both admin-only player identity helper functions were denied to User API;
- the role retained profile/settings/entitlement/tip/event/player/reaction grants.

The test branch currently has no published-tip rows, so a full Like/Unlike insert/delete cycle against a real tip row remains to be covered in staging once a controlled published test tip exists. No production User API grants were revoked. Production still has legacy grants until the new Worker and separate Admin API connection are deployed and verified.


### User API least-privilege verification (continued 2026-12-16)

Migration `migrations/20261216_user_api_least_privilege.sql` was applied to the isolated role-test branch. A direct connection as `predyktor_user_api` successfully read profiles, settings, entitlements, published tips, reaction rows, canonical events and player display records. A rollback-only write test passed profile/settings synchronization and Like/Unlike insert/delete.

Negative tests returned SQLSTATE 42501 for reads of legacy favorites, coupons, legacy predictions, admin event reviews and player aliases, and for execution of the archive-identity admin helper. Privilege checks confirm the two identity helpers are executable by `predyktor_admin_api` but not `predyktor_user_api`. The user role has no write privilege on canonical player records.

The new migration is test-branch evidence only. Production `predyktor_user_api` grants are unchanged pending a deployed Worker cutover, authenticated staging regression tests and activation of the dedicated Admin API connection.


#### Column-level User API hardening (2026-12-16)

A second-pass review found that table-level profile/settings writes were broader than the Worker code requires. The least-privilege migration now grants column-level writes only:

- `user_profiles`: INSERT only `auth_user_id,email,display_name`; UPDATE only `email,display_name,updated_at`; SELECT remains available for profile/role/status reads.
- `user_settings`: INSERT only `auth_user_id`; UPDATE only `locale,timezone,email_notifications,updated_at`.
- `published_tip_reactions`: SELECT and DELETE at table level; INSERT only `tip_id,auth_user_id,reaction`, with no ability to override `created_at`.

The migration was reapplied on the isolated role-test branch. A rollback-only positive test passed the profile upsert, settings insert/update, profile display-name update and Like/Unlike insert/delete paths. Negative tests confirmed SQLSTATE 42501 for profile role/status UPDATE and INSERT, settings owner reassignment, and reaction timestamp override. Column privilege checks confirm no User API INSERT/UPDATE on profile `role` or `status`, and no UPDATE of settings `auth_user_id`. Persistent read-only assertions are saved in `tests/sql/20261216_user_api_least_privilege_assertions.sql`; that script passed on the isolated role-test branch. Production grants remain unchanged.


## Admin test RLS visibility migration validation (2026-12-16)

Commit `f16a006` updates `migrations/20261216_admin_test_rls_visibility.sql` so the dedicated `predyktor_admin_test` role is added to every public RLS policy that already targets `predyktor_admin_api`, rather than maintaining a brittle hand-written list of policy names.

The migration was applied to the isolated Neon branch `stage1-role-tests-2026-12-16` (`br-old-voice-bhl9jzbd`). Before the migration, the branch had 14 public policies assigned to `predyktor_admin_api` and zero assigned to `predyktor_admin_test`. Afterward, all 14 admin API policies also included the test role; checks returned zero admin policies missing the test role and zero test-only policies. No unrelated policy was changed. Production was not touched.

An automated PostgreSQL 16 CI test now covers the migration's role-present behavior, idempotency, preservation of unrelated policies, and safe no-op behavior when the test role is absent. The test runs on pull requests and pushes to `architecture-v2` when this migration or its test changes.

## Manual archive merge provider-scope correction (2026-12-16)

The staging User API archive-merge preflight and guarded SQL function previously searched only `predyktor_archive`. The staging registry contains 2,031 ATP-scoped IDs and 839 WTA-scoped IDs; 2,497 scoped IDs have no legacy generic alias. The lookup now checks the legacy, ATP and WTA namespaces, requires one active canonical owner, and fails closed if an ID resolves to multiple active players. The selected provider scopes are recorded in merge audit metadata.

The SQL lookup migration was applied only to the isolated staging branch `br-green-river-bhcbm40k`. Runtime smoke tests for an ATP-only ID and a WTA-only ID both resolved the expected canonical owner and stopped at the deliberate `profiles_already_same` guard. No player merge or row rewrite occurred. The corresponding Worker change and Vitest contract test are under review on a branch based on `architecture-v2`; no Worker deployment or production change has been made.


## Admin archive candidate UI write-contract test (2026-12-16)

Frontend PR `nocturneONS/predyktor-www#146` adds a VM-backed regression test that executes the actual archive-candidate click handler in both the main and staging admin consoles with a mocked API. It verifies the POST route and full provenance payload (`archive_player_id`, name, source, season, source file and occurrences), review-list refresh on success, and button restoration/error display on failure. Dashboard syntax and clean frontend validation passed.

This is an automated UI request-contract test, not a live authenticated write to the staging database. The live UI write remains pending until the dedicated staging admin Auth user and URL/redirect configuration are ready.


## Staging Auth isolation correction and deployment workflow (2026-12-16)

Frontend PR `predyktor-www#147` was merged as `7b8e1d29f3643003e3ef3412452249e0a215b16a`. The staging admin console now uses the dedicated Supabase project `predyktor-auth-staging` (`ywuhdfisrrhpepxweggt`) and its publishable key; a regression test explicitly rejects the production Auth project reference. Frontend validation and syntax checks passed.

Read-only verification of the dedicated Supabase project showed it is `ACTIVE_HEALTHY`, with one confirmed Auth user. The isolated Neon staging branch `user-api-staging-isolated-2026-12-16` contains the matching Auth user profile with `role=admin` and `status=active`. No email address or credential is recorded in this audit note.

Cloudflare's deployed `predyktor-user-api-staging` settings show `SUPABASE_URL` points to the dedicated staging Auth project, `STAGING_DATABASE_ISOLATED=true`, and the allowed origin is `https://staging.predyktor-admin-staging.pages.dev`. Both `NEON_DATABASE_URL` and `NEON_ADMIN_DATABASE_URL` secret bindings exist. Secret values are intentionally not retrieved; therefore their exact target branch still requires a successful authenticated runtime request or a safe out-of-band verification.

Backend PR `predyktor#237` was merged as `446c6a69f8a72b388af99b133e1aff523f18924e`. The staging deployment workflow now validates and deploys the current `architecture-v2` frontend rather than stale pinned frontend commits. CI passed. The workflow remains explicitly gated by manual `workflow_dispatch` input `deploy_staging=true`; no deployment was triggered as part of this change.

Live authenticated admin-panel verification remains pending. The Auth user and admin profile exist, but no password or access token was available to perform the sign-in and end-to-end write test. Production Auth, production Worker, production database and production frontend remain unchanged.


### Staging Auth and Pages deployment verification update (2026-12-16, 22:xx UTC)

- The dedicated staging Supabase project has one confirmed Auth user and `last_sign_in_at` is populated. The matching isolated Neon profile has `role=admin`, `status=active`. This is evidence of an Auth sign-in at some point, but not proof that the current Pages admin console completed its login flow or that an admin API write succeeded.
- The staging admin Auth isolation change is merged in `predyktor-www` as `7b8e1d29f3643003e3ef3412452249e0a215b16a`. The current frontend tests pass and the production Auth project reference is prohibited by the test.
- The staging workflow's frontend checkout was corrected to use the current `architecture-v2` branch (backend PR `#237`, merge `446c6a69f8a72b388af99b133e1aff523f18924e`). Its CI validation passed. The run was triggered by a pull request, so the deploy job was correctly skipped; no Pages or Worker deployment occurred from that run.
- Cloudflare read-only inspection confirms Pages project `predyktor-admin-staging` is configured with production branch `main`. Its latest successful preview deployment is still associated with old frontend commit `879cb37a2c600624111a3d31af68b01fc65c28be`, not the merged Auth-isolation commit. A fresh staging deployment remains pending.
- Cloudflare Worker settings show the staging Worker is configured for the dedicated Supabase staging URL, `STAGING_DATABASE_ISOLATED=true`, and the intended staging Pages origin. Both Neon secret bindings are present. Secret values were not exposed or read.

Next gate: explicitly trigger the staging workflow with `deploy_staging=true`, verify the resulting Pages deployment is built from `architecture-v2`, then perform a live admin sign-in and a controlled, reversible write/read test against the isolated Neon branch. Production remains unchanged.
