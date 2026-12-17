# P0-C production rollout rehearsal (2026-12-17)

**Scope:** disposable Neon branch `rehearsal-p0c-prod-roles-2026-12-17` (`br-cold-lake-bhnwsaos`), created from the production branch at LSN `0/4EA00548`. Untouched recovery copy: `recovery-pre-p0c-2026-12-17` (`br-nameless-smoke-bh4svl9g`, same LSN, no compute). Production was not changed.

**Plan limits found:** Neon Free allows 1 snapshot and 10 branches. A new snapshot could not be created (the 16.12 baseline occupies the slot), so the recovery branch is the pre-change recovery point. PITR window is 6 h. Branch protection is unavailable on this plan.

## Applied on the rehearsal branch, in order
1. Group roles (`20261216_provider_ingestion_roles.sql`).
2. Four guarded functions (`*_guard.sql`), with `_login_prod` aliases.
3. `20261216_provider_ingestion_rls.sql` (RLS + grants, with `_login_prod` aliases).
4. Six `*_login_prod` LOGIN roles (random throwaway passwords, branch only).
5. `20261218_provider_production_login_memberships.sql`.

## Finding fixed during rehearsal
Step 5 as written in PR #251 failed on a production restore: `ALTER ROLE ... NOSUPERUSER NOCREATEROLE ...` returns 42501 for `neondb_owner` (only a superuser may change the SUPERUSER attribute). Fixed by keeping `ALTER ROLE ... INHERIT` only; the preflight block already asserts the login has no elevated attributes. The corrected migration then passed its own `$verify$` block.

## Results (SQL level, impersonating each login with SET ROLE): 60/60 checks passed
Per provider (sts, betfan, efortuna, lvbet, superbet, betclic): login attributes clean; exactly one membership (own group); no inherited other-provider/user_api/owner role; no direct table grants; SET ROLE to the group denied (42501); RLS shows own-provider markets only (0 cross-provider rows visible); `predictions` not readable; direct INSERT on `tennis_event_provider_ids` denied; owner-only merge function denied; guarded function recognises the login as its provider.

## Not covered (still open before production)
- HTTP/Worker-level test through dedicated Hyperdrive (SET ROLE is not the same as a real login session).
- Own-provider write path and a controlled sync per provider on production-sized data.
- Rollback rehearsal and connection-limit sizing (6 configs x min 5 = 30 origin connections).
- Production Hyperdrive creation and secret handling.

## Second finding (pre-production check, 23:00)
`predyktor_user_api` is the only non-BYPASSRLS role in production and holds SELECT on all 10 RLS tables (plus INSERT/UPDATE on `tennis_player_aliases` and `tennis_player_provider_ids`). With only the provider RLS migration applied, it saw **0 rows** in 8 tables (e.g. markets 0/21 717, odds history 0/104 222): the User API would have stopped returning odds and identity data. Fixed by `20261218_user_api_rls_compat_policies.sql`, which mirrors the existing grants and adds nothing. Re-verified on the rehearsal branch: User API sees all rows in all 10 tables; STS login still sees 0 cross-provider markets.

## Third finding: cutover needs a production code release
Production STS Worker code on `main` inserts directly into `tennis_event_provider_ids` (`workers/sts/sync.ts`). Provider roles are denied that by design; `architecture-v2` uses `upsert_provider_event_mapping()` instead. Switching the Worker to its dedicated login therefore requires deploying the `architecture-v2` STS/shared code to production first (11 files, +326/-88 vs `main`), not only a Hyperdrive change.
