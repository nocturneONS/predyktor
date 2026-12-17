# Provider staging role isolation — implementation status

**Updated:** 2026-12-17  
**Target:** Neon staging branch `user-api-staging-isolated-2026-12-16` (`br-green-river-bhcbm40k`).  
**Production:** untouched.

## Completed

- Six dedicated provider LOGIN principals and six matching NOLOGIN groups exist on the isolated staging branch. Each login has only its matching group membership; no SUPERUSER/BYPASSRLS and no cross-provider group membership.
- Logins use inherited membership so queries work with Hyperdrive transaction pooling. Per-login checks confirmed `session_user = current_user`, own provider role USAGE, and no USAGE for the other five provider roles.
- Provider role, guarded-function and ingestion-RLS migrations are represented in source and applied to this staging branch. RLS policies and guarded functions recognize the matching staging login principal.
- SQL visibility checks returned only each provider's rows: STS 387, Betfan 8,180, eFortuna 642, LVBet 2,194, Superbet 2,308, Betclic 6,351. Cross-provider role access was denied. RLS write probes were rolled back and left no rows.
- Six dedicated Hyperdrive configurations have been created, each pointed at the isolated staging branch with its matching provider login. Pool size is 5; caching is disabled. Credentials were handled without writing passwords to the repository or report.
- Staging Wrangler configurations now select the corresponding dedicated Hyperdrive and set `DEPLOYMENT_ENV=staging` plus the exact provider group name. The six target worker names are the staging workers.
- The provider DB helper verifies the authenticated login and inherited provider-group USAGE in one query, which is compatible with transaction pooling and fails closed on identity mismatch.
- An automated workflow validates TypeScript, unit tests and six Wrangler dry-runs, then provisions ephemeral sync tokens, deploys only the six staging workers, and performs health/discovery/preview plus a controlled one-event sync for each provider.

## Runtime verification attempts

1. Workflow run 50126027002 failed at STS because the previous helper depended on session-level `SET ROLE`, which Hyperdrive transaction pooling does not preserve between queries. The helper was changed to verify inherited membership in one query.
2. Workflow run 50127605891 passed validation and deployment, then failed at STS with an RLS violation for `tennis_player_provider_ids`. The staging RLS policy and four guarded functions were updated to map each staging login to its provider, and those SQL changes were applied to the isolated staging branch.
3. The STS sync path wraps each event in a transaction and rolls it back on any error, so the failed RLS attempt did not leave a partial event write. The next marked workflow run will repeat the full six-provider deployment and runtime smoke test against the corrected staging policies.

**Current state:** SQL isolation and dedicated Hyperdrive provisioning are verified. Final HTTP/runtime verification for all six staging workers is pending the run triggered by this commit. Do not mark P0-B done until that run passes and the expected database writes are confirmed.

## Runtime run safeguards

- The workflow is gated on commit message `[run-staging-cutover]`; only a commit with that marker deploys.
- It deploys the six staging Worker names from staging Wrangler configs and does not target production Worker names/configs.
- Sync tokens are generated ephemerally in CI; database passwords and sync tokens are not committed.
- No production role, grants, RLS policy, worker, Hyperdrive configuration, or secret has been changed.
