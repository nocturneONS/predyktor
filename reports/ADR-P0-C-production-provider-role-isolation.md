# ADR P0-C — Production provider role isolation

**Status:** Proposed; production rollout requires explicit approval after review  
**Date:** 2026-12-17  
**Scope:** six active production ingestion Workers (STS, Betfan, eFortuna, LVBet, Superbet, Betclic)

## Context and verified baseline

Read-only production inspection on 2026-12-17 confirmed:

- Neon production branch: `production` (`br-broad-poetry-bht3ehzc`), ready, not protected.
- Only `neondb_owner` and `predyktor_user_api` were present in the production role inventory; no provider ingestion roles exist yet.
- The six active provider production Workers share Hyperdrive `neon-database-predyktor` (`16702b5fd9fa453693895cdb3b3e0a29`) and connect as `neondb_owner`.
- `neondb_owner` has BYPASSRLS, CREATEROLE and CREATEDB. Provider RLS is disabled on the audited tables. The current workers therefore have database authority beyond their provider.
- The production Neon compute reports max_connections=901 and max autoscaling size 2 CU. One read at 2026-12-17 19:09 UTC observed 6 client connections (1 as owner); this is a point-in-time sample, not a peak baseline.
- Existing manual snapshot `baseline-before-stabilization-2026-12-16` exists, and a restore drill was performed on 2026-12-16. It is not a fresh pre-cutover recovery point.
- The production branch's Neon metadata currently says `protected=false`; enable/verify branch protection as part of the approved rollout preparation, not in this proposal.

The exact inventory and the production-to-staging separation are recorded in `reports/P0-001-provider-role-isolation-audit.md`. P0-B now verifies the same login/inherited-role model through six dedicated staging Hyperdrives and deployed workers (PR #250; staging workflow run 50133539515 passed).

## Decision

Use six distinct production LOGIN roles, each a member of only its matching NOLOGIN provider group. Keep each connection's `current_user=session_user`; policies and guarded functions identify the fixed provider-specific login name. Do not rely on session `SET ROLE`, because Hyperdrive transaction pooling resets session state.

The app helper already checks the exact compile-time provider role and verifies inherited group USAGE in one query when `PROVIDER_DB_ROLE` is set. Each production Worker will receive only its matching Hyperdrive and exact `PROVIDER_DB_ROLE` value.

Role names:
- Groups: `predyktor_sts_ingest`, `predyktor_betfan_ingest`, `predyktor_efortuna_ingest`, `predyktor_lvbet_ingest`, `predyktor_superbet_ingest`, `predyktor_betclic_ingest`.
- Logins: `predyktor_sts_ingest_login_prod`, `predyktor_betfan_ingest_login_prod`, `predyktor_efortuna_ingest_login_prod`, `predyktor_lvbet_ingest_login_prod`, `predyktor_superbet_ingest_login_prod`, `predyktor_betclic_ingest_login_prod`.

Credentials are provisioned only through the authenticated Neon role workflow and entered directly into the matching Cloudflare Hyperdrive configuration. Passwords never enter Git, logs, the PR, or this ADR.

## Rollout plan (not executed)

1. Review and merge the P0-B code after PR checks and human review.
2. Establish a fresh production recovery point: create a manual Neon snapshot immediately before the change, verify it is listed, and create a disposable restore branch to prove it is usable. Confirm the Neon production branch is protected.
3. Capture a production baseline: provider Worker health, sync/error rates, Hyperdrive connection counts/latency, Neon compute and connection usage, and a representative ingestion timestamp per provider. Sample peak usage before sizing Hyperdrive limits.
4. Rehearse the complete production SQL on a fresh restore branch from the new snapshot: group-role migration, required guarded functions, RLS/grants, provider login memberships, positive/negative SQL tests, and rollback.
5. Provision six production LOGIN roles with no elevated attributes. Apply `migrations/20261218_provider_production_login_memberships.sql` only after the group roles, production login identities and RLS policies are ready. Verify each login has exactly one inherited membership, cannot SET ROLE, and has no direct grants beyond inherited provider-group privileges.
6. Apply the reviewed provider RLS/grant and guard-function migrations on production in one controlled window. Keep existing owner-based workers running during preparation; as BYPASSRLS owners, they retain the current behavior while new policies are installed.
7. Create six production Hyperdrives pointed at the production endpoint and database, one login per configuration. Cloudflare enforces a minimum origin connection limit of 5 per Hyperdrive; six configs therefore allow up to 30 combined origin connections. The old shared config limit is 20. Confirm measured peak use and Neon capacity before deployment, and start with no more than the verified demand.
8. Deploy one provider at a time, beginning with the lowest-risk/lowest-volume provider. For each: update only its production binding and exact role variable; verify Worker health, database identity, one controlled sync, own-row visibility/write, cross-provider denial, and error/latency metrics. Hold between providers and stop on any unexpected error.
9. After all six pass, verify every production Worker points to its unique Hyperdrive/login and no normal Worker or pipeline uses `neondb_owner`. Leave the old shared Hyperdrive intact until a separate dependency audit confirms it has no consumers.

## Acceptance checks

For each provider login:

- `session_user=current_user=<provider-specific production login>`.
- `pg_has_role(session_user, '<matching group>', 'USAGE') = true`; USAGE is false for all other provider groups.
- Login attributes: LOGIN, INHERIT, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOREPLICATION, NOBYPASSRLS.
- Exactly one role membership; `SET ROLE` to the group, another provider, `predyktor_user_api`, `neondb_owner`, or `cloud_admin` is denied.
- Required own-provider operations succeed; cross-provider SELECT exposes zero rows; cross-provider INSERT/UPDATE is rejected.
- Worker runtime confirms its dedicated Hyperdrive and role binding; one event sync persists only that provider's rows.
- Health, ingestion freshness, errors, database load and connection use remain within the captured baseline throughout the hold period.

## Rollback

Rollback is per Worker and begins by restoring that Worker to its recorded previous version and old shared Hyperdrive binding, then removing `PROVIDER_DB_ROLE` from that Worker configuration so the deployed compatibility helper uses the legacy path. The shared owner route is emergency-only and reopens the original isolation risk; page the operator and stop the rollout if it is used.

Keep newly created roles, Hyperdrives, RLS policies and the manual snapshot during recovery. Do not drop roles or delete Hyperdrives as part of rollback. Because `neondb_owner` bypasses RLS, keeping the policies enabled does not block the old Worker. After service recovery, investigate and prepare a corrected one-provider retry. Revoke a new credential only if compromise is suspected and after confirming no Worker still uses it.

## Risks and open gates

- Current production branch metadata reports `protected=false`.
- The observed 6 connections are not a peak measure. Six Cloudflare configs have a minimum aggregate connection allowance of 30 versus 20 on the old config; size and observe before cutover.
- Production changes are gated on a fresh snapshot and a verified restore, branch protection, a completed restore-branch rehearsal, successful P0-B review/merge, a production health/usage baseline, and explicit approval for the rollout.
- Do not copy the staging migration verbatim: production uses separate `*_login_prod` principals and must be rehearsed against a restore of production.
- No production role, grant, RLS policy, Worker, Hyperdrive, secret, or data was changed while preparing this ADR.
