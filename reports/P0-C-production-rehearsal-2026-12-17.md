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
