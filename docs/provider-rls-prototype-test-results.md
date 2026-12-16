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

Policies derive provider identity from the active database role, not a request parameter or user-set session variable. Event mappings and player aliases/provider IDs permit cross-provider SELECT where identity matching needs it; writes remain provider-scoped. Markets/outcomes/odds are scoped through the parent mapping chain. Match-review queue rows and history are scoped by their provider column. Only STS/eFortuna receive player identity write privileges because only their deployed bundles use those write paths.

Provider roles have SELECT on canonical `tennis_events` and `tennis_players`, but no UPDATE/INSERT/DELETE on those shared canonical tables. This is intentional until canonical writes are moved behind narrowly guarded DB functions.

## Test results

All six provider roles were tested through the shared test login with `SET LOCAL ROLE`.

- Own-provider market visibility: positive for all six.
- Other-provider market visibility: zero rows for all six.
- Own-provider review queue visibility: correct for providers with existing review rows.
- Other-provider review queue visibility: zero rows for all six.
- Cross-provider event-mapping INSERT: rejected for all six.
- Cross-provider event-mapping UPDATE: zero rows affected for all six.
- Own-provider insert/update chain: passed for all six across event mapping, market, outcome, first-odds row, odds history, match review and review history. Test writes were rolled back inside PL/pgSQL subtransactions.
- STS/eFortuna own-provider alias, player-provider-ID and identity-review writes: passed.
- STS/eFortuna cross-provider alias INSERT: rejected.
- Exact-name merge unchecked function: EXECUTE denied to all six provider roles.
- Provider-scoped merge wrapper: correct provider accepted; mismatched provider rejected for all six.
- A real exact-token-set merge preflight was executed under the STS role using two synthetic test profiles, then rolled back. Both fixture profiles were subsequently deleted.
- Final residual marker check: zero test rows remain in provider tables.

## Important limits and next work

This is a tested RLS prototype on the dedicated role-test branch, not a production migration. The policies are granted to `*_ingest_test` roles only.

The deployed code still performs direct updates to canonical `tennis_events` in `workers/shared/canonical-event-db.ts` and provider sync modules. It also creates canonical player records in some identity-resolution paths. Those writes cannot be enabled for provider roles as broad table grants. They need a guarded database function and/or a safe transaction-order refactor that first establishes the provider mapping, then performs the canonical metadata update.

The provider-scoped merge wrapper has been added to the backend code and a production migration file has been prepared, but production role creation, migration execution, provider credential provisioning and Worker cutover are intentionally not done. The staging User API remains fail-closed pending a separately provisioned staging Neon credential.
