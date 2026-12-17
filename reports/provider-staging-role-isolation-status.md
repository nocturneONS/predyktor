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
3. Run 50129645463 passed TypeScript, all tests (287 passed, 2 skipped), six Wrangler dry-runs, secret provisioning, and deployment of all six staging Workers. The STS HTTP sync then failed because the `capture_first_tennis_odds_update()` trigger reads `tennis_event_odds_history` while provider roles had INSERT but no SELECT. Each STS event is wrapped in a transaction, and the error path rolls it back.
4. Added the minimum required SELECT grant and a provider-scoped SELECT RLS policy for odds history to the migration. Applied those two changes to the isolated staging branch. Read tests as all six dedicated logins show access only to rows for their own provider (STS 1,453; Betfan 37,444; eFortuna 2,425; LVBet 6,037; Superbet 8,929; Betclic 33,468). Run 50130640217 passed validation and deployed all six workers. STS, Betfan, eFortuna, LVBet, and Superbet health/discovery/controlled sync passed. Betclic reached its sync but the chosen event inserted outcomes and history in one SQL statement; RLS correctly could not see the just-inserted outcomes while evaluating the history insert. The Betclic code now writes outcomes first and provider-scoped history in a second statement within the same event transaction. Run 50131566882 passed validation/deployment and the five existing-provider syncs. Betclic reached its sync, wrote the outcomes statement, then RLS denied the first-update/history writes because the inserted outcomes were not visible to same-statement policy checks. The transaction rolled back. Betclic now performs the outcomes upsert first, then inserts first-update and history rows in later statements in the same event transaction. A new marked run will repeat validation and the six-provider runtime smoke.

**Current state:** P0-B staging cutover and runtime verification are complete. GitHub Actions run 50133539515 passed typecheck, unit tests (287 passed, 2 skipped), six Wrangler dry-runs, six staging deployments, health/discovery/preview checks, and controlled provider writes. Post-run SQL confirmed fresh market updates and odds-history writes for every provider (see final evidence below). No production resources were changed.

## Runtime run safeguards

- The workflow is gated on commit message `[run-staging-cutover]`; only a commit with that marker deploys.
- It deploys the six staging Worker names from staging Wrangler configs and does not target production Worker names/configs.
- Sync tokens are generated ephemerally in CI; database passwords and sync tokens are not committed.
- No production role, grants, RLS policy, worker, Hyperdrive configuration, or secret has been changed.


**Latest verification attempt:** GitHub Actions run 50129645463 deployed all six workers, but the STS one-event sync returned HTTP 502 (`permission denied for table tennis_event_odds_history`). The subsequent staging migration update is narrowly scoped as described above; rerun required before P0-B can be closed.
\n\n**Latest verification attempt:** GitHub Actions run 50130640217: validation and six staging deployments passed; five provider syncs passed; Betclic sync was rejected by the history RLS policy because outcomes were created in the same SQL statement. The staging transaction rolled back. The source change now separates the writes; rerun required before P0-B can be closed.\n\n\n**Latest verification attempt:** GitHub Actions run 50131566882: validation, deployment, and STS/Betfan/eFortuna/LVBet/Superbet controlled syncs passed. Betclic hit `tennis_event_odds_first_update` RLS on the newly created outcomes. The transaction rolled back. The Betclic write path now separates outcomes, first-update, and history into ordered statements so each RLS check sees its own provider outcomes. Rerun required before P0-B can be closed.\n

**Validation note:** Run 50132252346 stopped before deployment due to a missing comma in the Betclic outcome CTE. The syntax was corrected in the branch; no Worker or secret was changed in this attempt. A fresh marked run will validate before deployment.


**Data verification follow-up:** Run 50132489707 passed HTTP smoke for all six workers. A post-run SQL check confirmed new staging writes for STS, eFortuna, LVBet, Superbet, and Betclic, but no recent Betfan rows or provider-event mapping. The old smoke check accepted a 200 response even when Betfan's nested `shared_persistence.events_saved` was zero (the first discovered fixture had no canonical match). Updated the smoke test to try up to ten discovered Betfan references one at a time and require at least one persisted event. P0-B remains open until the stricter test passes and Betfan persistence is verified.


## Final P0-B evidence — 2026-12-17

GitHub Actions run [50133539515](https://github.com/nocturneONS/predyktor/actions/runs/50133539515) completed successfully:
- TypeScript validation and all repository unit tests passed (287 passed, 2 skipped).
- Six staging Wrangler configurations passed dry-run.
- Six dedicated ephemeral sync tokens were provisioned and six staging Worker deployments succeeded.
- Authenticated health and discovery passed for all six providers; applicable preview routes passed; controlled sync succeeded for STS, Betfan, eFortuna, LVBet, Superbet, and Betclic.
- The smoke test now requires Betfan's nested persistence result to report at least one saved event; it tries up to ten candidate event references one at a time, preventing a 200 response with zero writes from being treated as success.
- Post-run SQL on the isolated Neon staging branch showed fresh provider-owned market updates and odds history in the last 30 minutes:

| Provider | Markets updated | Odds-history rows |
|---|---:|---:|
| STS | 14 | 4 |
| Betfan | 121 | 47 |
| eFortuna | 21 | 6 |
| LVBet | 33 | 12 |
| Superbet | 72 | 19 |
| Betclic | 125 | 59 |

Earlier failed attempts were safely rolled back per event transaction. Their diagnoses and fixes remain documented above. Six login-role checks confirmed each login has USAGE only on its own provider role, and SQL visibility checks showed no cross-provider rows. Hyperdrive connection pooling is handled through inherited membership verification without session-level `SET ROLE`.

P0-B is complete for staging. Production roles, grants, RLS, Workers, Hyperdrive and secrets remain unchanged. Production rollout remains a separately reviewed operation.
