# P0-001 / P0-007 — Provider database identity and RLS isolation audit

**Audit date:** 2026-12-17  
**Scope:** read-only inspection of production Cloudflare Worker bindings, Hyperdrive configuration metadata, Neon role attributes/privileges, provider Worker source, and staging RLS behavior.  
**Safety:** no production or staging Worker, Hyperdrive configuration, secret, role, grant, or RLS policy was changed during this audit.

## Executive finding

The active production bookmaker ingestion Workers do not have separate database identities. Six active writers share one Cloudflare Hyperdrive configuration whose configured PostgreSQL username is `neondb_owner`.

The inspected `neondb_owner` role is a LOGIN role with:
- `BYPASSRLS = true`;
- `CREATEROLE = true`;
- `CREATEDB = true`;
- `SUPERUSER = false`.

It has INSERT/UPDATE rights on the provider event, market, outcome, odds-history, alias and provider-ID tables inspected. Because it bypasses RLS, provider-specific row policies cannot isolate these Workers while they connect as this role.

Production RLS is disabled on the inspected provider-ingestion tables, and no dedicated `predyktor_*_ingest` roles were present in the production role inventory. The current provider-isolation migration is therefore not deployed in production.

## Cloudflare configuration evidence

The following production Workers all use the same Hyperdrive configuration ID `16702b5fd9fa453693895cdb3b3e0a29`, named `neon-database-predyktor`, whose configured database user is `neondb_owner`:

| Worker | Provider mode | WRITE_ENABLED |
|---|---|---:|
| `predyktor-betclic-ingest-prod` | write | true |
| `predyktor-betfan-ingest` | write | true |
| `predyktor-efortuna-ingest-prod` | write | true |
| `predyktor-lvbet-ingest-prod` | write | true |
| `predyktor-sts-ingest-prod` | write | true |
| `predyktor-superbet-ingest-prod` | write | true |
| `predyktor-comeon-ingest-prod` | read_only_probe | false |

The Hyperdrive API response was inspected through an allowlist of non-secret metadata only. Passwords and connection strings were not retrieved or displayed.

## Production Neon evidence

The production role inventory contains `neondb_owner`, `cloud_admin`, `predyktor_user_api`, and the `token_roles` group among the relevant non-system roles. It does not contain dedicated provider ingestion roles such as `predyktor_sts_ingest`, `predyktor_betfan_ingest`, or the other provider roles defined by the repository migrations.

The `neondb_owner` role is LOGIN, INHERIT, BYPASSRLS, CREATEROLE and CREATEDB, but not SUPERUSER. It has effective INSERT/UPDATE permissions on the provider tables inspected.

RLS is disabled in production on:
- `tennis_event_provider_ids`
- `tennis_event_markets`
- `tennis_event_outcomes`
- `tennis_event_odds_first_update`
- `tennis_event_odds_history`
- `tennis_player_aliases`
- `tennis_player_provider_ids`
- `tennis_player_identity_review`
- `admin_event_match_reviews`
- `admin_event_match_review_history`

## Provider Worker source inspection

The six provider Worker implementations inspected (Betclic, Betfan, eFortuna, LVBet, STS and Superbet) create a PostgreSQL client directly from `env.HYPERDRIVE.connectionString` and connect. No `SET ROLE`, `SET SESSION AUTHORIZATION`, or equivalent role-switch statement was found in their `index.ts` or `sync.ts` files.

Therefore, merely changing a Worker binding to a login role that is a member of a NOLOGIN provider group will not make the current RLS policies work as written unless the connection's effective `current_user` is switched to the group role (or the policy design is changed to identify the login principal).

## Provider staging branch topology — important correction

The provider-ingestion staging Workers do **not** use the same Neon branch as the staging User API Worker:
- The shared staging Hyperdrive config `e779d92266c54ae3a947ca9d99464808` points to branch `br-lucky-hill-bhzntpe8`. That branch had **zero** `predyktor_*` roles and RLS disabled on all four checked provider tables (`tennis_event_provider_ids`, `tennis_event_markets`, `tennis_event_outcomes`, `tennis_event_odds_history`).
- The separate eFortuna staging Hyperdrive config `747aeb10892449f79e984851868076a7` points to branch `br-floral-bread-bhrwelfa`. That branch had only the `predyktor_user_api` role among `predyktor_*` roles and RLS disabled on all four checked provider tables.
- Both staging Hyperdrive configs use `neondb_owner`, which has `BYPASSRLS=true`.

The RLS behavior tests below were run on `br-green-river-bhcbm40k`, the staging branch used by the staging User API Worker. That branch has the role groups and provider policies, but it is **not** the branch currently used by the provider-ingestion staging Workers. The tests validate the SQL policy design on that branch only; they are not end-to-end staging provider Worker tests.

A full role inventory on `br-green-river-bhcbm40k` also showed that the actual NOLOGIN roles defined in `20261216_provider_ingestion_roles.sql` (for example `predyktor_sts_ingest` and `predyktor_betfan_ingest`) are absent there. Only the corresponding `*_ingest_test` roles exist. Thus the staging policy test exercises test-only role names, not the exact production role names in the migration. The provider role-principal migration has not yet been applied to the User API staging branch.

Before changing provider staging credentials or applying RLS, designate one canonical provider staging branch (or explicitly maintain separate branches), then provision the per-provider principals, grants, policies and Hyperdrive configs on the actual branch each staging Worker will use.

## Staging RLS behavior test

The staging database has provider RLS enabled and test policies that map `CURRENT_USER` to a provider name. The shared `predyktor_ingestion_login_test` login is a member of the provider test roles.

A read-only transaction demonstrated the policy behavior:
- As `predyktor_ingestion_login_test`, `current_user` remained that login and the query saw **0** rows in `tennis_event_markets`.
- After `SET ROLE predyktor_sts_ingest_test`, `current_user` became the STS role and the same query saw **387** market rows.
- The transaction was rolled back.

This confirms that role membership alone is not sufficient for the existing `CURRENT_USER`-based policy mapping. The Worker must assume the provider role, or the policy must be redesigned.

A second read-only transaction verified both the isolation and the shared-login weakness:
- After assuming `predyktor_sts_ingest_test`, the market query returned only STS rows (387).
- After resetting and assuming `predyktor_betfan_ingest_test`, the same login returned only Betfan rows (8,180).
- The shared `predyktor_ingestion_login_test` login can assume both provider test roles. It is therefore useful as a broad test harness but must never become a production provider credential.

The shared test login is not suitable as a production credential: it has membership in multiple provider test roles and can switch between them. The individual `predyktor_*_ingest_test` roles are NOLOGIN group roles, not separate provider login principals.

## Risk

A compromised active provider Worker currently has the database authority of `neondb_owner`, not a provider-limited role. It can bypass row-level security and write beyond its own provider's data scope.

This is a material least-privilege gap. It is separate from the User API 42501 issue documented in the P0-004 audit.

## Recommended target architecture

1. Keep the existing provider roles as NOLOGIN privilege groups with the audited table/function grants.
2. Provision a distinct LOGIN principal for each provider. Each login must be a member of exactly one provider group and must not inherit Admin API, User API, another provider, `neondb_owner`, or `cloud_admin` privileges.
3. Ensure the provider connection assumes the matching group role before executing any SQL. With the current policy design, `current_user` must be `predyktor_sts_ingest`, `predyktor_betfan_ingest`, etc. This can be done by an explicit, fixed `SET ROLE` in the provider-specific Worker after connecting, or by revising the policies to use a stable provider-specific login identity. Select one model and test it end-to-end.
4. Give each production provider Worker its own Hyperdrive configuration and login credential. Do not share one owner credential or one login that can switch into every provider role.
5. Apply `20261216_provider_ingestion_roles.sql` and its guard-function prerequisites, then `20261216_provider_ingestion_rls.sql`, only after the actual Worker login identities and their role-switch behavior have been tested on staging.
6. Verify each provider can read/write its own rows and is denied access to another provider's rows. Also verify the login cannot SET ROLE to any other provider or Admin role.
7. Only after all staging tests pass, plan a controlled production migration with a rollback path and a one-provider-at-a-time Hyperdrive cutover.

## Required staging acceptance tests

For every provider:
- `session_user` identifies that provider's unique LOGIN principal.
- `current_user` is the matching provider group role before any data query/write.
- Own-provider SELECT/INSERT/UPDATE operations succeed.
- Cross-provider SELECT returns no rows.
- Cross-provider INSERT/UPDATE fails with an RLS violation.
- `pg_has_role(login, other_provider_group, 'MEMBER')` is false for every other provider.
- The login cannot SET ROLE to Admin API, User API, `neondb_owner`, or `cloud_admin`.
- Worker smoke tests confirm the role is set on every fresh Hyperdrive connection.

## Explicit non-actions

- No production or staging credentials were read.
- No production role, grant, RLS policy, Hyperdrive configuration, Worker binding, or secret was changed.
- No production migration or deployment was performed.
