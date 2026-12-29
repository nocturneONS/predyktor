# Provider RLS prototype — Stage 1 test results

Date: 2026-12-16  
Branch: Neon `stage1-role-tests-2026-12-16` (`br-old-voice-bhl9jzbd`)  
Environment: isolated child branch of PREDYKTOR production. No production Worker binding or production data was changed by these tests.

## Roles

Created six NOLOGIN role groups for the prototype:

- `predyktor_sts_ingest_test`
- `predyktor_betfan_ingest_test`
- `predyktor_efortuna_ingest_test`
- `predyktor_lvbet_ingest_test`
- `predyktor_superbet_ingest_test`
- `predyktor_betclic_ingest_test`

Each role has no SUPERUSER, CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS. They are not table owners. The existing staging login test role was granted membership solely to exercise `SET ROLE`; do not reuse that shared test login in production.

## RLS coverage

RLS was enabled on ten provider-owned tables:

- `tennis_event_provider_ids`
- `tennis_event_markets`
- `tennis_event_outcomes`
- `tennis_event_odds_first_update`
- `tennis_event_odds_history`
- `admin_event_match_reviews`
- `admin_event_match_review_history`
- `tennis_player_aliases`
- `tennis_player_provider_ids`
- `tennis_player_identity_review`

Policies derive provider identity from the active database role, not a request parameter or arbitrary user-set session variable. Event mappings and player aliases/provider IDs permit cross-provider SELECT where identity matching needs it. Provider roles have SELECT only on `tennis_event_provider_ids`; direct INSERT/UPDATE/DELETE was revoked. Writes go through `upsert_provider_event_mapping`, which validates the caller role, canonical player pair, Warsaw date, provider collision and any mapping re-home. Markets/outcomes/odds are scoped through the parent mapping chain. Match-review queue rows and history are scoped by their provider column. The production RLS migration also preserves the existing `predyktor_user_api` SELECT policy on review rows/history as a temporary compatibility bridge, because the current Admin UI still reads them through User API. Remove that temporary policy only after the dedicated Admin API role and Worker are deployed. Only STS/eFortuna receive player identity write privileges because only their deployed bundles use those write paths.

Provider roles have SELECT on canonical `tennis_events` and `tennis_players`, but no UPDATE/INSERT/DELETE on those shared canonical tables. Canonical event creation is performed by `create_provider_canonical_event`, granted only to STS (the only provider adapter that seeds canonical events). It validates the active provider role, two active player IDs, duplicate pair/date and atomically creates the event plus provider mapping. Metadata updates are performed by `update_provider_event_metadata`: provider-exclusive events may be updated; shared events may only receive missing tournament/competition labels and same-Warsaw-day schedule updates. Cross-day changes to shared events are rejected for identity review.

## Test results

All six provider roles were tested through the shared test login with `SET LOCAL ROLE`.

- Own-provider market visibility: positive for all six.
- Other-provider market visibility: zero rows for all six.
- Own-provider review queue visibility: correct for providers with existing review rows.
- Other-provider review queue visibility: zero rows for all six.
- Temporary User API compatibility: after adding SELECT-only RLS policies for `predyktor_user_api`, its review and review-history counts matched the existing full read surface; provider roles remained restricted to their own review rows.
- Direct event-mapping INSERT/UPDATE: denied for all six; `tennis_event_provider_ids` is SELECT-only.
- Guarded mapping upsert: passed for all six on valid player-pair/date fixtures; wrong player-pair mapping was rejected for all six.
- Mapping method compatibility: after the migration guard was aligned with the shared resolver's supported method list, `provider_id` mapping upsert passed independently under all six provider roles. Each call used that provider's own existing event mapping and was rolled back.
- Guarded mapping re-home: LVBet and eFortuna passed a valid same-player-pair/same-Warsaw-day re-home from a provider-exclusive source event to a shared target; writes were rolled back.
- Cross-provider event-mapping INSERT: rejected for all six.
- Cross-provider event-mapping UPDATE: zero rows affected for all six.
- Own-provider insert/update chain: passed for all six across guarded event mapping, market, outcome, first-odds row, odds history, match review and review history. Test writes were rolled back inside PL/pgSQL subtransactions.
- Guarded canonical event metadata update: own mapped event accepted for all six; event not mapped to the caller's provider rejected; cross-provider shared-event date shift rejected. All metadata writes were rolled back.
- Guarded canonical event creation: STS atomically created an event and own provider mapping using two active canonical player IDs; the write was rolled back. Duplicate player-pair/Warsaw-date creation was rejected. The other five roles do not have EXECUTE on this function.
- STS/eFortuna own-provider alias, player-provider-ID and identity-review writes: passed.
- STS/eFortuna cross-provider alias INSERT: rejected.
- Exact-name merge unchecked function: EXECUTE denied to all six provider roles.
- Provider-scoped merge wrapper: correct provider accepted; mismatched provider rejected. EXECUTE is granted only to STS/eFortuna, the only adapters with player-identity merge paths.
- `tennis_player_has_archive_identity(uuid)` is granted only to STS/eFortuna; other providers cannot execute this identity helper.
- A real exact-token-set merge preflight was executed under the STS role using two synthetic test profiles, then rolled back. Both fixture profiles were subsequently deleted.
- Final residual marker check: zero test rows remain in provider tables.

## Important limits and next work

This is a tested RLS prototype on the dedicated role-test branch, not a production migration. The policies are granted to `*_ingest_test` roles only.

The deployed code still performs direct updates to canonical `tennis_events` in `workers/shared/canonical-event-db.ts` and provider sync modules. It also creates canonical player records in some identity-resolution paths. Those writes cannot be enabled for provider roles as broad table grants. They need a guarded database function and/or a safe transaction-order refactor that first establishes the provider mapping, then performs the canonical metadata update.

The provider-scoped merge wrapper has been added to the backend code and production migrations have been prepared for mapping, event creation, metadata updates and player merge. Production role creation, migration execution, provider credential provisioning and Worker cutover are intentionally not done. The staging User API remains fail-closed pending a separately provisioned staging Neon credential.
