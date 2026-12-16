# Admin API database access audit

Audit date: 2026-12-16  
Source: `workers/user-api/index.ts` on `architecture-v2`, especially the admin-route switch to `NEON_ADMIN_DATABASE_URL`.

## Connection and authorization flow

The Worker authenticates the Supabase user and loads their own profile through the normal User API connection. It checks that the caller has an active admin profile before switching the SQL client to `NEON_ADMIN_DATABASE_URL` for `/admin/*` routes. The separate Admin API database role therefore does not replace the User API's user-profile authentication step; it backs the privileged admin route queries and writes.

The production Worker has not yet been deployed with the separate Admin API connection. Do not revoke the current User API function permissions or enable the new connection until the Admin API role, grants, secret and end-to-end route tests are ready.

## Direct table access required by current admin routes

| Table | Required operations | Reason |
|---|---|---|
| `published_tips` | SELECT, INSERT, UPDATE | Admin tip list, create, publish and edit |
| `published_tip_audit` | INSERT | Append publication/audit records |
| `published_tip_settlements` | SELECT, INSERT | List and create settlement records |
| `predictions` | SELECT | Candidate predictions |
| `prediction_event_locks` | SELECT | Prediction/event lock context |
| `ml_v2_predictions` | SELECT | Model prediction context |
| `ml_v2_prediction_settlements` | SELECT | Model settlement context |
| `tennis_events` | SELECT, UPDATE | Event review and result updates |
| `tennis_players` | SELECT, UPDATE | Player/ranking review |
| `tennis_event_provider_ids` | SELECT | Provider identity context |
| `tennis_event_markets` | SELECT | Market context |
| `tennis_event_outcomes` | SELECT | Outcome context |
| `tennis_event_odds_first_update` | SELECT | Opening-odds context |
| `tennis_event_odds_history` | SELECT | Odds-history context |
| `tennis_player_identity_review` | SELECT, UPDATE | Player identity review |
| `admin_event_match_reviews` | SELECT | Event match review queue |
| `prediction_archive_identity_reviews` | SELECT, UPDATE | Archive identity decisions |
| `tennis_ranking_identity_review` | SELECT, UPDATE | Ranking identity decisions |
| `betfan_alias_review` | SELECT | Provider alias review |
| `v_ml_v2_daily_comparison` | SELECT | Model monitoring |
| `zeus_strategy_picks` | SELECT | Strategy-pick review |
| `tennis_player_aliases` | SELECT, INSERT, UPDATE | Canonical player alias maintenance |
| `tennis_player_provider_ids` | SELECT, INSERT, UPDATE | Canonical provider-player ID maintenance |
| `admin_action_audit` | INSERT | Admin action audit log |
| `app_private.user_profiles` | SELECT, UPDATE | Admin user-management screen |

The admin route code does not directly write `tennis_event_provider_ids`; provider mapping changes are handled by the provider-side guarded function. It does not directly write `admin_event_match_reviews`; it reads the queue and uses guarded admin functions for decisions.

## Function EXECUTE requirements

Current admin routes directly call:

- `admin_merge_player_into_archive_owner(uuid,text,uuid)`
- `admin_merge_tennis_events(uuid,uuid,uuid)`
- `admin_resolve_event_match_review(bigint,uuid,uuid,text,text,uuid,text)`
- `admin_update_event_match_review(bigint,text,text,text,uuid,text)`
- `tennis_player_has_archive_identity(uuid)`
- `tennis_player_surname_key(text)`

The two lower-level helpers `admin_merge_player_archive_scope_collision` and `admin_merge_tennis_events_by_identity` are internal dependencies of SECURITY DEFINER functions and are not directly granted to the Admin API role.

## RLS policies needed for Admin API

After the provider RLS migration enables RLS, the Admin API role also needs all-row SELECT policies on provider mapping, markets, outcomes, first odds, odds history and the event-match review queue. It needs all-row SELECT/INSERT/UPDATE policies on player aliases and provider-player IDs, and all-row SELECT/UPDATE policies on player identity review. Table grants still constrain the permitted operations.

The current User API temporarily retains its existing SELECT policies on event-match review rows/history until the separate Admin API deployment is complete. Remove those compatibility policies only after the new Admin API is live and verified.

## Prepared migrations

- `migrations/20261216_provider_ingestion_roles.sql` creates `predyktor_admin_api` as NOLOGIN/NOINHERIT.
- `migrations/20261216_admin_api_db_permissions.sql` grants the audited table, sequence and function surface and adds Admin API RLS policies.
- `migrations/20261216_admin_function_exec_role_separation.sql` moves the four directly invoked admin-function EXECUTE grants from User API to Admin API.

## Remaining rollout gates

1. Validate the Admin API SQL paths with the dedicated role on an isolated branch.
2. Confirm the Admin API Worker has the separate `NEON_ADMIN_DATABASE_URL` secret and correct role credential through a supported secure provisioning path.
3. Deploy the Worker refactor and verify admin reads/writes end-to-end while ordinary User API routes continue using `predyktor_user_api`.
4. Only then apply the production function-execution separation migration and remove the temporary User API review-read compatibility policy when safe.
5. Keep all admin DB functions guarded by active-admin profile checks; the DB role alone is not a substitute for user authorization.

## Isolated Admin API role test

The prepared `admin_api_db_permissions.sql` migration was applied on the isolated `stage1-role-tests-2026-12-16` branch to the existing NOLOGIN Admin API role.

- Role attributes: NOLOGIN, NOINHERIT, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOBYPASSRLS.
- The resulting table grant list contains only the 25 audited tables and only the operations shown in the matrix above.
- Admin API can read provider mappings, markets, outcomes, first odds, odds history, event-match review queue, player aliases/provider IDs and player identity review through its explicit RLS policies.
- Admin API can update alias/provider-ID/player-identity rows and canonical event/player/archive-review fixtures under its grants; all test updates were rolled back.
- Admin API cannot INSERT or UPDATE provider event mappings directly; the provider mapping table remains SELECT-only for this role.
- Required identity/audit sequences have USAGE only.
- Only the four directly invoked admin functions are granted to Admin API; internal SECURITY DEFINER dependencies remain owner-only.
- The test branch had no ranking-review fixture, so a direct ranking-review UPDATE was not exercised. Its table grant is limited to SELECT/UPDATE.

No production Admin API role, table grants, RLS policy or Worker binding was changed during this test. The role and migration are prepared; secure credential provisioning and end-to-end Worker validation remain outstanding.
