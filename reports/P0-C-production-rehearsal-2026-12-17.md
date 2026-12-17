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

## Production rollout, STS (2026-12-17, 23:05–23:20 Warsaw)
1. Production SQL applied in two transactions: provider groups + guarded functions; then provider RLS together with `20261218_user_api_rls_compat_policies.sql` (the transaction aborts on any User API visibility regression; result: 100% visible in all 10 tables).
2. `predyktor_sts_ingest_login_prod` created (LOGIN, INHERIT, no elevated attributes, one membership with SET FALSE, no direct grants); 6/6 SQL checks passed. Hyperdrive `predyktor-sts-ingest-prod-isolated-2026-12-17` (`874edfbd…`, limit 5, cache off).
3. First cutover (version `35d13245`) failed a controlled sync in 3/4 batches (RLS on `tennis_event_odds_history` from a single-statement CTE; one guarded date-mismatch failing a whole batch). Rolled back to v94 (`b9a335ae`) within minutes; rollback verified by a controlled sync (4/4, 0 errors).
4. Fix #258 (separate statements; per-fixture skip on guarded mapping rejection). Root cause reproduced and fix verified as the prod login on a production restore.
5. Second cutover (version `3cc118a0`): controlled sync 4/4 batches, 19 matches, 15 markets, 2 odds-history rows, 0 write errors; other providers untouched.

**Rollback for STS:** deploy version `b9a335ae` (shared Hyperdrive, owner). Keep roles, RLS and the new Hyperdrive.

**Next:** Betfan, eFortuna, LVBet and Superbet use the same single-statement outcome+history CTE and need the #258-style fix before their cutover. Betclic was already split in #250. Hold STS through at least one scheduled run (01:07) before the next provider.

## Production rollout, remaining five providers (2026-12-17, 23:25–00:00 Warsaw)
- #259: Superbet CTE split (same defect as STS); per-fixture skip of guarded mapping rejections for eFortuna, LVBet, Superbet, Betclic; Betfan adds them to its skip list. Betfan, eFortuna and LVBet already wrote outcomes, first odds and history in separate statements.
- Five production logins created by SQL (35/35 checks: clean attributes, one membership with SET FALSE, no cross-provider/user_api/owner inheritance, no direct grants, RLS own-only, `predictions` denied, guards recognise the login). Five Hyperdrives (limit 5, cache off).
- Controlled syncs through the orchestrator workflows on the dedicated logins:
  - eFortuna `658762f6`: 4/4 batches, 30 markets, 0 write errors.
  - LVBet `5d6da118`: 2/2, 62 markets, 0 write errors.
  - Superbet `0b68b796`: 7/7, 93 markets, 0 write errors.
  - Betclic `66754028`: 4/4, 327 markets, 346 odds changes, 0 write errors.
  - Betfan `a908a869`: 6/8 clean; 2 batches persisted 2 of 3 events, each with one `canonical_mapping_conflict`. The previous Betfan version (owner) also fails one batch with the same data conflict tonight (`BETFAN event is already linked to a different canonical event`), so this is a data-identity item, not a permissions failure. Needs identity review.
- Finding: the eFortuna and Superbet deploy workflows hard-coded `checkout ref: main`; the first dispatch silently redeployed `main` with the shared owner Hyperdrive. Fixed on the release branch and redeployed (#260).
- Live configuration merged to `architecture-v2` in #260. **`main` still has the shared Hyperdrive in all provider production configs and its deploy workflows run on push to `main`.**

Rollback (per Worker, previous versions on the shared owner Hyperdrive): STS b9a335ae, Betfan 2f10c7f8, eFortuna 2b0d8af8, LVBet 468bcb85, Superbet 50e5f85c, Betclic d0ad32d3.

Still on the shared owner Hyperdrive: `predyktor-comeon-ingest-prod` (not in the orchestrator provider list; candidate for Stage 8 cleanup).
