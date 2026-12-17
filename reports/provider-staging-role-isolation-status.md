# Provider staging role isolation — implementation status

**Date:** 2026-12-17  
**Scope:** dedicated User API staging Neon branch only. No production resources were changed.

## Implemented on the isolated staging branch

Target branch: `user-api-staging-isolated-2026-12-16` (`br-green-river-bhcbm40k`).

Applied the repository provider role definitions, guarded provider functions and provider-ingestion RLS policies. The existing Admin API group role was already present, so the role migration was applied for the six provider groups only.

Created six NOLOGIN privilege groups:
- `predyktor_sts_ingest`
- `predyktor_betfan_ingest`
- `predyktor_efortuna_ingest`
- `predyktor_lvbet_ingest`
- `predyktor_superbet_ingest`
- `predyktor_betclic_ingest`

Created six distinct LOGIN principals:
- `predyktor_sts_ingest_login_stg`
- `predyktor_betfan_ingest_login_stg`
- `predyktor_efortuna_ingest_login_stg`
- `predyktor_lvbet_ingest_login_stg`
- `predyktor_superbet_ingest_login_stg`
- `predyktor_betclic_ingest_login_stg`

Each login was verified to have:
- LOGIN enabled, NOINHERIT, no SUPERUSER, no BYPASSRLS;
- exactly one membership, its matching provider NOLOGIN group;
- no direct SELECT or INSERT privileges on provider markets;
- no membership in any other provider group.

The Neon role-creation API also added default SELECT grants on future public tables. These default grants were explicitly revoked for all six login principals and verified absent afterward.

## SQL-level isolation tests

For each login, a database transaction executed `SET ROLE <matching_provider_group>`, checked `session_user` and `current_user`, and queried provider markets. The query returned rows only for the matching provider:

| Provider | Rows visible after SET ROLE |
|---|---:|
| STS | 387 |
| Betfan | 8,180 |
| eFortuna | 642 |
| LVBet | 2,194 |
| Superbet | 2,308 |
| Betclic | 6,351 |

A further write-isolation test attempted to insert a market row linked to a different provider while each login had assumed its own provider role. All six attempts were rejected by PostgreSQL RLS with a row-level security violation. The transaction was rolled back and a follow-up query confirmed that zero probe rows persisted.

A negative role-switch test also attempted to assume a different provider's NOLOGIN group from each login principal. All six cross-provider `SET ROLE` attempts were denied by PostgreSQL.

The SQL role tests are successful. They are not yet end-to-end HTTP tests through the deployed Cloudflare Workers.

## Worker code

PR #247 was merged into `architecture-v2`:
- shared `connectProviderDatabase` helper;
- fixed compile-time role identifiers (never derived from request data);
- staging fail-closed behavior when `DEPLOYMENT_ENV=staging` and the provider role binding is missing or mismatched;
- `SET ROLE` after each provider DB connection;
- runtime verification that `current_user` matches the provider role;
- connection close on role verification failure;
- backward-compatible production behavior until production credentials are provisioned;
- unit coverage for missing/mismatched bindings, successful assumption, production compatibility, and identity mismatch.

CI for the merged code passed:
- Cloudflare Workers CI: 29 test files passed, 1 skipped; 286 tests passed, 2 skipped.
- Staging User API workflow validation: passed; deploy job skipped as expected for this PR.
- Official settlement tests: passed.

## Remaining staging cutover

The provider staging Workers still use their old shared Hyperdrive bindings, and those bindings still point to the legacy provider staging branches. They have **not** been switched to the six new login principals.

The next required step is to create six distinct Hyperdrive configurations against the isolated staging branch, each using its matching login. The connection password must be entered through an approved secret-provisioning path; it was not copied into Git, logs, or this report. After the six Hyperdrive configuration IDs are available:
1. create/update each provider's staging Wrangler config;
2. set `DEPLOYMENT_ENV=staging` and its exact `PROVIDER_DB_ROLE`;
3. deploy the staging Workers only;
4. run authenticated health, preview, discovery and one-event write/persistence tests;
5. verify each Worker's runtime `session_user` and `current_user`, and verify cross-provider access is denied.

Until that cutover is complete, the live provider staging Workers are not yet protected by the new per-provider credentials, even though the staging DB roles and Worker code are prepared.

## Explicit non-actions

- No production role, grant, RLS policy, Worker, Hyperdrive configuration, or secret was changed.
- No staging Worker Hyperdrive binding or secret was changed.
- No staging provider Worker was deployed as part of this implementation.
