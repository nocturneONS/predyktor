# Provider Worker database access audit

Audit date: 2026-12-16. Scope: deployed Cloudflare Worker bundles, live bindings and Neon role model.

## Executive finding

All six production provider Workers use the same Hyperdrive binding ID, 16702b5fd9fa453693895cdb3b3e0a29, and the same HYPERDRIVE binding:

- predyktor-sts-ingest-prod
- predyktor-betfan-ingest
- predyktor-efortuna-ingest-prod
- predyktor-lvbet-ingest-prod
- predyktor-superbet-ingest-prod
- predyktor-betclic-ingest-prod

The shared Hyperdrive is named neon-database-predyktor and connects to production Neon as neondb_owner. All six production Workers currently have PROVIDER_MODE=write and WRITE_ENABLED=true. Provider-specific DB roles cannot be achieved by changing Neon grants alone: each Worker needs a separate credential/Hyperdrive boundary.

## Deployed SQL table references

Static extraction from the deployed bundles (R=SELECT, I=INSERT, U=UPDATE, D=DELETE; — means no reference found):

| Table | STS | Betfan | eFortuna | LVBet | Superbet | Betclic |
|---|---|---|---|---|---|---|
| tennis_events | R/I/U | R/U | R/I/U | R/U | R/I/U | R/I/U |
| tennis_event_provider_ids | R/I/U | R/I/U | R/I/U | R/I/U | R/I/U | R/I/U |
| tennis_event_markets | R/I/U | R/I/U | R/I/U | R/I/U | R/I/U | R/I/U |
| tennis_event_outcomes | R/I/U | R/I/U | R/I/U | R/I/U | R/I/U | R/I/U |
| tennis_event_odds_first_update | I | I | I | I | I | I |
| tennis_event_odds_history | I | I | I | I | I | I |
| admin_event_match_reviews | R/I/U | I/U | R/I/U | R/I/U | R/I/U | R/I/U |
| admin_event_match_review_history | I | — | I | I | I | I |
| tennis_players | R/I | R | R/I | R | R | R |
| tennis_player_aliases | R/I/D | R | R/I/D | R | R | R |
| tennis_player_provider_ids | R/I/U | — | R/I/U | — | — | — |
| tennis_player_identity_review | R/I/U | — | R/I/U | — | — | — |

These are SQL references in the deployed bundles; they do not prove every branch runs on every ingestion cycle.

## Important implementation details

- Provider mapping rows carry a provider discriminator. Markets and outcomes link through event_provider_id and market_id; odds history links through outcome_id.
- admin_event_match_reviews is used as an ingestion-created review queue. Workers insert/update rows and can automatically mark reviews approved after deterministic event identity resolution. The history table is append-only from the provider bundles.
- tennis_events and tennis_players are shared canonical entities. Some provider code updates event schedule/tournament metadata before or while relinking provider mappings. A simple RLS rule requiring an existing own-provider mapping may break legitimate resolution paths. Refactor or encapsulate these updates before strict event-row RLS.
- STS and eFortuna bundles call public.merge_exact_name_player_duplicates(uuid[]). It is SECURITY INVOKER and dynamically updates every FK table referencing tennis_players. Its production ACL has now been hardened: PUBLIC EXECUTE was revoked on production and on the STS/eFortuna staging branch; EXECUTE is retained for neondb_owner only. The live provider Workers remain functional because they still use neondb_owner. This is a temporary owner-only boundary, not the final provider-role design. Production migration `migrations/20261216_provider_player_merge_guard.sql` and the backend call to `merge_exact_name_player_duplicates_for_provider(uuid[],text)` are prepared. The wrapper was tested on the isolated role-test branch. Apply the migration only after the six production provider roles exist.

## Existing provider staging Worker topology

The provider staging Workers do not currently use the Stage 1 role-test branch. STS/eFortuna staging share Hyperdrive `predyktor-identity-resolution-staging` (ID `747aeb10892449f79e984851868076a7`), which targets Neon branch `identity-resolution-staging-2026-12-14`; both are in write mode with writes enabled. Betfan/LVBet/Superbet/Betclic staging share Hyperdrive `neon-predyktor-staging` (ID `e779d92266c54ae3a947ca9d99464808`), targeting branch `sts-first-pair-phrase-test-2026-12-08`; Betclic is write-enabled, while Betfan/LVBet/Superbet are preview mode with writes disabled. Both Hyperdrive configs authenticate as `neondb_owner`. These are separate Neon child branches, not production, but they are not the dedicated Stage 1 role-test branch.

## Staging role gap

The existing staging group predyktor_ingestion_provider_test has SELECT/INSERT/UPDATE on event, market, outcome and odds tables, but not the complete privileges needed by the deployed identity-review and admin-review paths. No RLS is enabled on the twelve provider-related tables in the test branch. Table grants alone would permit cross-provider row changes.

## Target provider-role design

Create separate roles and credentials:
- predyktor_sts_ingest
- predyktor_betfan_ingest
- predyktor_efortuna_ingest
- predyktor_lvbet_ingest
- predyktor_superbet_ingest
- predyktor_betclic_ingest

Each role should be LOGIN only when its own Hyperdrive credential is provisioned. No role should own tables, be superuser, create roles or bypass RLS.

Proposed access boundaries (all writes must be protected by provider-scoped RLS):

- Shared canonical reads: tennis_events, tennis_players, tennis_event_provider_ids and required player identity lookup tables.
- Provider mappings: SELECT only on `tennis_event_provider_ids`; all INSERT/UPDATE operations go through `upsert_provider_event_mapping`, a role-guarded SECURITY DEFINER function that validates the active provider role and identity constraints.
- Markets/outcomes: SELECT/INSERT/UPDATE on tennis_event_markets and tennis_event_outcomes, scoped through the parent provider mapping.
- Odds: INSERT on tennis_event_odds_history; SELECT/INSERT/UPDATE on tennis_event_odds_first_update; scope through outcome → market → provider mapping.
- Review queue: SELECT/INSERT/UPDATE on admin_event_match_reviews; SELECT/INSERT on admin_event_match_review_history; both scoped by provider.
- Player identity writes: only STS and eFortuna bundles reference writes to tennis_player_aliases, tennis_player_provider_ids and tennis_player_identity_review. Scope those writes to the current provider.
- Player aliases: SELECT across canonical aliases; INSERT/DELETE only for own provider aliases.
- Canonical `tennis_events`: provider roles have SELECT only. Canonical creation and metadata changes go through `create_provider_canonical_event` (STS only) and `update_provider_event_metadata` (all six, provider-scoped). No direct event table writes are permitted.
- Canonical `tennis_players`: provider roles have SELECT only. Exact-name duplicate consolidation goes through `merge_exact_name_player_duplicates_for_provider` (STS/eFortuna only); the unchecked merge function is not executable by provider roles.
- Sequences: USAGE only on sequences needed by each provider's INSERT paths; never ALL SEQUENCES.

RLS is required on provider-owned rows in tennis_event_provider_ids, tennis_event_markets, tennis_event_outcomes, tennis_event_odds_first_update, tennis_event_odds_history, tennis_player_aliases, tennis_player_provider_ids, tennis_player_identity_review, admin_event_match_reviews and admin_event_match_review_history. Derive the provider discriminator from the authenticated DB role, not a request parameter or arbitrary session variable. Preserve cross-provider SELECT only where current identity/event resolution SQL requires it.

## RLS prototype results (2026-12-16)

A dedicated prototype was applied to Neon branch `stage1-role-tests-2026-12-16` using six NOLOGIN provider roles. RLS was enabled on the ten provider-owned mapping, market, outcome, odds, review and player-identity tables listed above. All six roles passed own-provider insert/update tests and were denied cross-provider writes. Market and review queue reads were limited to own provider; mapping and player identity lookups retained cross-provider SELECT where required. STS/eFortuna passed own-provider player identity writes and were denied cross-provider alias writes. The unchecked exact-name merge function was denied to all six roles; a provider-scoped SECURITY DEFINER wrapper accepted the correct provider and rejected mismatches. A synthetic exact-token merge was executed under STS and rolled back; fixtures were cleaned up. Full details: `docs/provider-rls-prototype-test-results.md`.

This prototype grants policies only to `*_ingest_test` roles on the test branch. It is not production-ready. Canonical `tennis_events` and `tennis_players` remain shared and are not writable by provider test roles. Current Worker code still has direct canonical event updates and player-identity write paths that need guarded DB functions/refactoring before production role cutover.

## Rollout gates

1. Merge and validate the guarded provider code on a reviewable branch; run TypeScript validation and all Worker unit tests. The current branch's `workers-ci.yml` only runs on `main` pushes, pull requests, or manual dispatch; no CI run has yet been associated with the latest `architecture-v2` commits.
2. Create the six NOLOGIN role principals using `migrations/20261216_provider_ingestion_roles.sql`.
3. Apply the guarded function migrations in this order:
   - `20261216_provider_event_create_guard.sql`
   - `20261216_provider_event_metadata_guard.sql`
   - `20261216_provider_event_mapping_guard.sql`
   - `20261216_provider_player_merge_guard.sql`
4. Apply `20261216_provider_ingestion_rls.sql` to grant the exact table/sequence surface and enable provider-scoped RLS. Verify all six roles have no direct event or mapping writes and no BYPASSRLS/owner privileges.
5. Provision each role's LOGIN credential through a supported secure path and create six separate Hyperdrive configurations. Do not put credentials in Git, chat or workflow files.
6. Run authenticated staging ingestion for every provider, including a schedule update, mapping re-home, market/outcome upsert, odds history insert and review queue operation. Compare event, mapping, market, outcome and odds counts against the current owner-backed staging Workers.
7. Replace production Hyperdrive bindings one Worker at a time only after tests pass. Verify ingestion after each cutover and retain an immediate rollback path to the previous Hyperdrive configuration.

## Safety status

No production Worker binding, Neon role or production data was changed during this audit. Staging User API remains fail-closed. This is an audit/design document, not an executable migration.


## Latest compatibility check (2026-12-16)

The DB mapping guard now accepts the full resolver method set, including `provider_id`, while retaining the provider-role checks. The `provider_id` upsert was exercised independently under each of the six test roles using that provider's own event mapping; all six passed and each test was rolled back. The migration is still prepared on `architecture-v2`; no production migration or provider Hyperdrive cutover has occurred.
