# PREDYKTOR — stan prac i przekazanie zespołowi

**Data aktualizacji:** 2026-12-17  
**Repozytorium:** `nocturneONS/predyktor`  
**Domyślna gałąź:** `main`  
**Gałąź architektoniczna:** `architecture-v2`  
**Status całości:** IN PROGRESS — nie wykonywać produkcyjnego cutoveru bez spełnienia warunków poniżej.

## 1. Najważniejszy stan na moment przekazania

1. Izolacja ról dostawców została przygotowana i zweryfikowana SQL-owo na dedykowanej gałęzi Neon staging `user-api-staging-isolated-2026-12-16` (`br-green-river-bhcbm40k`). Utworzono sześć grup NOLOGIN i sześć loginów NOINHERIT, z oddzielnym dostępem per provider.
2. Kod Workerów z bezpiecznym `SET ROLE` i weryfikacją `current_user` został scalony do `architecture-v2` przez PR #247. Dokumentacja stanu została scalona przez PR #248.
3. **Nie wykonano jeszcze przełączenia stagingowych Workerów Cloudflare na sześć dedykowanych Hyperdrive.** Nie zmieniano staging Worker bindings/secrets ani nie wdrażano staging Workerów. Nie ma jeszcze end-to-end HTTP proof.
4. Audyt produkcji potwierdził, że sześć aktywnych writerów providerów współdzieli jeden Hyperdrive z rolą `neondb_owner`, a RLS dla tabel providerowych nie jest włączone. Produkcja nie została zmieniona.
5. Ostatni run `Official settlement unit tests` na commit `6e726e39c940fdaf7afafd8f9b30d9c6744d986b` zakończył się błędem jednego testu (259 pozostałych przeszło): `test_enrichment_maps_winner_loser_odds_and_mto_flags` — `KeyError: winner_mto`. Przyczyna: test używał stałej daty 2026-12-09, poza siedmiodniowym oknem pokrycia źródła MTO na dzień uruchomienia 2026-12-17. Kod produkcyjny prawidłowo nie emituje pól MTO poza tym oknem.
6. Przygotowano poprawkę wyłącznie testu w PR #249: fixture korzysta z daty lokalnej Europe/Warsaw przesuniętej o jeden dzień wstecz. Ta sama poprawka jest już obecna na architecture-v2, ale nie na main. PR #249 przenosi ją na main; PR pozostaje otwarty. Nie uzyskano potwierdzenia zielonego CI dla PR #249 (status checks nie zwróciły żadnego wyniku), więc nie traktować go jako DONE.

## 2. Zrealizowane prace i dowody

| Obszar | Status | Dowód |
|---|---|---|
| Audyt produkcyjnych ról providerów | DONE — audyt, bez zmian | PR #245 |
| Korekta opisu topologii staging i zakresu testu RLS | DONE | PR #246 |
| Fail-closed guard tożsamości staging User API / Neon branch | DONE w kodzie; wdrożenie runtime do potwierdzenia | PR #242 |
| Rozdzielenie staging principal ingestion/admin | PR scalony; zastosowanie migracji staging wymaga osobnego potwierdzenia | PR #243 |
| Worker helper: dokładne `SET ROLE`, sprawdzenie `current_user`, fail-closed w staging | DONE w `architecture-v2` | PR #247 |
| Sześć providerowych grup i loginów na dedykowanej gałęzi Neon staging; testy SELECT/INSERT/cross-role | DONE SQL-level | PR #248 / `reports/provider-staging-role-isolation-status.md` |
| Staging Worker Hyperdrive cutover i testy HTTP | BLOCKED / TODO | Wymaga sześciu Hyperdrive i bezpiecznego provisioningu haseł |
| Produkcyjna separacja sześciu writerów | TODO — HIGH | PR #245 wykazał współdzielony `neondb_owner`; brak zmian produkcji |
| Produkcyjny User API 42501 | AUDYT DONE, naprawa i E2E TODO | PR #244; exact failing request niepotwierdzony, bo Worker Observability było wyłączone |
| Osobny workflow odświeżania oficjalnych wyników na staging | Kod/workflow przygotowane; runtime DB refresh niepotwierdzony | PR #239; pierwszy run zakończył się błędem uwierzytelnienia do staging Neon, przed SQL write |
| Admin Result Review: wszystkie nierozstrzygnięte daty | DONE w kodzie | PR #240 |
| WTA official API account header | DONE w kodzie | PR #241 |
| Roczne archiwa ATP/WTA | Aktualizowane; format roczny zachowany | commity 10b3d7f, e0a0098, 98e00af |
| Dropping Odds cross-bookmaker snapshot i normalizacja tożsamości rynku/selekcji | DONE w tym zakresie; nie zastępuje pełnego słownika kanonicznego | PR/commit #231, SHA 114ddd182 |
| Wstrzymanie automatycznego usuwania eventów do audytu retencji | DONE jako zabezpieczenie | commit 93a10a9 |

## 3. Izolacja providerów — szczegóły staging

Dedykowana gałąź Neon: `user-api-staging-isolated-2026-12-16` / `br-green-river-bhcbm40k`.

Grupy NOLOGIN:
- `predyktor_sts_ingest`
- `predyktor_betfan_ingest`
- `predyktor_efortuna_ingest`
- `predyktor_lvbet_ingest`
- `predyktor_superbet_ingest`
- `predyktor_betclic_ingest`

Loginy staging:
- `predyktor_sts_ingest_login_stg`
- `predyktor_betfan_ingest_login_stg`
- `predyktor_efortuna_ingest_login_stg`
- `predyktor_lvbet_ingest_login_stg`
- `predyktor_superbet_ingest_login_stg`
- `predyktor_betclic_ingest_login_stg`

Zweryfikowano: LOGIN + NOINHERIT, bez SUPERUSER/BYPASSRLS, dokładnie jedno członkostwo w odpowiedniej grupie, brak bezpośrednich SELECT/INSERT na provider markets i brak członkostwa w obcych grupach. Domyślne SELECT grants dodane przez Neon API zostały cofnięte i sprawdzone.

Testy SQL:
- widoczność po `SET ROLE`: STS 387, Betfan 8 180, eFortuna 642, LVBet 2 194, Superbet 2 308, Betclic 6 351;
- sześć prób cross-provider INSERT odrzuconych przez RLS; zero probe rows pozostało po rollback;
- sześć prób `SET ROLE` do obcej grupy odrzuconych.

To są testy SQL, nie testy HTTP Workerów.

## 4. Blokery i ograniczenia bezpieczeństwa

- Nie wpisywać haseł DB do repo, PR, logów ani dokumentacji.
- Nie przełączać produkcyjnych Workerów ani Hyperdrive w ramach tego zadania.
- Staging cutover wymaga sześciu oddzielnych Hyperdrive skierowanych do powyższej gałęzi Neon i loginów providerowych, bez współdzielenia credentiali.
- Provisioning haseł musi odbyć się zatwierdzoną, bezpieczną ścieżką. Dotychczas żadne staging Worker binding/secret nie zostały zmienione.
- Produkcyjne role i RLS wymagają osobnego projektu migracji, planu rollbacku i zatwierdzenia. Nie kopiować staging migracji wprost do produkcji.
- Produkcyjny User API: PR #244 dokumentuje brakujące uprawnienia dla wybranych tras administracyjnych i prawdopodobne SQLSTATE 42501; dokładne historyczne żądanie nie zostało potwierdzone z powodu wyłączonej obserwowalności.
- Workflow staging official results refresh: nie uruchamiać zapisu dopóki `STAGING_NEON_DATABASE_URL` nie wskazuje na izolowaną gałąź i nie przejdzie weryfikacji branch ID. Pierwszy run nie dotarł do SQL write z powodu błędu auth.

## 5. Następne kroki — kolejność dla kolejnego zespołu

### P0-A — domknąć PR #249
1. Sprawdzić status checks PR #249.
2. Jeżeli CI nadal nie startuje, sprawdzić konfigurację triggerów dla pull_request do `main`; nie uznawać pustego statusu za sukces.
3. Po zielonym CI zmergować PR #249 do `main`.
4. Potwierdzić, że `Official settlement unit tests` przechodzą bez pomijania testu.

### P0-B — staging provider cutover (bez produkcji)
1. Zweryfikować aktualny stan sześciu loginów i gałęzi `br-green-river-bhcbm40k`.
2. Bezpiecznie provisionować hasła/login credentials i utworzyć sześć osobnych Hyperdrive configs do właściwej gałęzi Neon.
3. Uzupełnić wyłącznie staging Wrangler configs: `DEPLOYMENT_ENV=staging`, dokładny `PROVIDER_DB_ROLE` i właściwy Hyperdrive binding.
4. Wdrożyć tylko staging Workery.
5. Wykonać authenticated health, preview, discovery i kontrolowany test zapisu jednego eventu dla każdego providera.
6. Potwierdzić w runtime `session_user` / `current_user`, właściwy zakres danych, odmowę cross-provider i brak wpływu na pozostałe providery.
7. Dopiero po dowodach runtime oznaczyć staging cutover jako DONE.

### P0-C — produkcyjne role providerów
1. Przygotować osobny ADR i migrację z backupem/rollbackiem.
2. Utworzyć dedykowane produkcyjne loginy/role i oddzielne Hyperdrive.
3. Testy pozytywne/negatywne i etapowy rollout; żadnych zmian produkcji przed zatwierdzeniem planu.

### P0-D — User API 42501
1. Włączyć/zweryfikować bezpieczną obserwowalność produkcyjnego User API.
2. Odtworzyć failing request i skorelować z SQLSTATE.
3. Naprawić minimalne granty lub funkcje DB; nie nadawać szerokich praw.
4. Testy end-to-end: admin, Free, Premium, anonim, IDOR i granice entitlementów.

### P1 — wyniki i archiwa
1. Naprawić staging Neon URL/credentials dla workflow official results refresh.
2. Potwierdzić expected branch ID i wykonać manualny refresh wyłącznie na staging.
3. Sprawdzić wyniki, statusy cancelled/finished, brak duplikatów i archiwa roczne.
4. Nie wykonywać automatycznego czyszczenia eventów przed zamknięciem audytu retencji.

## 6. Linki do dowodów

- PR #242 — https://github.com/nocturneONS/predyktor/pull/242
- PR #243 — https://github.com/nocturneONS/predyktor/pull/243
- PR #244 — https://github.com/nocturneONS/predyktor/pull/244
- PR #245 — https://github.com/nocturneONS/predyktor/pull/245
- PR #246 — https://github.com/nocturneONS/predyktor/pull/246
- PR #247 — https://github.com/nocturneONS/predyktor/pull/247
- PR #248 — https://github.com/nocturneONS/predyktor/pull/248
- PR #249 — https://github.com/nocturneONS/predyktor/pull/249
- Merged Worker role isolation commit — https://github.com/nocturneONS/predyktor/commit/f7fadf25769867be3f9f5db4e1ede6d983099bc1
- Provider staging isolation report — https://github.com/nocturneONS/predyktor/blob/architecture-v2/reports/provider-staging-role-isolation-status.md
- Latest failing official settlement run — https://github.com/nocturneONS/predyktor/actions/runs/50026172674

## 7. Ważna uwaga o gałęziach

PR #242–#248 z pracami nad izolacją ról były scalane do `architecture-v2`. Repozytorium ma domyślną gałąź `main`. Porównanie GitHub przy pierwotnym przekazaniu wykazało 187 commits ahead / 9 behind. Nowsze porównanie wieczorem 2026-12-17 wykazało 188 ahead / 11 behind względem main (gałęzie diverged). Najnowszy stan opisano w sekcji 8. Przed kolejnym wdrożeniem trzeba zaplanować kontrolowaną integrację; nie wykonywać automatycznego merge ani nie zakładać, że main zawiera całą pracę z architecture-v2.

**Kryterium zamknięcia przekazania:** kolejny zespół ma zacząć od P0-A, następnie P0-B. Nie wykonywać zmian produkcyjnych w ramach staging cutover.


## 8. Follow-up work after the initial handoff — 2026-12-17 evening

### P0-B — provider staging Hyperdrive isolation
**Runtime staging verification: DONE.** GitHub Actions run [50133539515](https://github.com/nocturneONS/predyktor/actions/runs/50133539515) passed:
- six isolated staging Worker deployments and all six staging config dry-runs;
- authenticated health, discovery, preview and controlled sync for STS, Betfan, eFortuna, LVBet, Superbet and Betclic;
- post-run SQL confirmed provider-owned market updates and odds-history rows: STS 14/4, Betfan 121/47, eFortuna 21/6, LVBet 33/12, Superbet 72/19, Betclic 125/59.
PR #255 was merged to `architecture-v2` to align all six staging Wrangler configs. PR #250 remains open with the implementation and runtime evidence; do not treat its PR state as evidence that staging runtime is incomplete. No production resource changed.

### P1 — official results staging refresh
Staging prediction totals from read-only SQL:
- 259 settled regular results;
- 5 void official cancellations;
- 7 void retirements;
- 1 void walkover;
- 1 unresolved prediction.
The staging `app_private.user_coupon_legs` table currently has zero rows.

A further integrity issue was found: event `711065b8-d26d-4a95-840f-922c912e8a5a` (Lorenzo Joaquin Rodriguez vs Guillen Meza Alvaro) has a one-set TDI score `4-6` for a BO3 match. Prediction 282 correctly remains unresolved with `official_score_incomplete`, but the event reconciliation code had attached the row as a regular result and marked the event finished. Do not treat this as a completed match or settle prediction 282.

**Regression guard added on PR #254 head:**
- regular event results must pass `completed_score` for the event's `best_of` before metadata is attached or event status becomes finished;
- `best_of` is read from associated predictions, with BO3 default and BO5 for Next Gen if no prediction exists;
- a one-set 4-6 / BO3 regression test was added.
Official settlement CI run [50158632639](https://github.com/nocturneONS/predyktor/actions/runs/50158632639) (#649) passed. This is a code/test fix only; no staging DB record was rewritten.

PR #254 remains OPEN and is not mergeable against `architecture-v2`. The branch is 60 commits ahead and 11 behind; it needs a controlled integration/rebase, not an automatic merge. PR #253 records the P1 status and is documentation-only; its updated head passed CI run #650 ([50158860134](https://github.com/nocturneONS/predyktor/actions/runs/50158860134)).

The staging workflow push run #30 ([50154251797](https://github.com/nocturneONS/predyktor/actions/runs/50154251797)) was skipped by design. It is not a successful staging refresh. A manual `workflow_dispatch` is still required on branch `fix/staging-official-results-refresh`, with `confirm_staging_refresh=true`, the enable variable and the expected Neon staging branch ID. The connected GitHub actions in this session do not expose workflow dispatch, so this operational step remains pending. After it runs, verify the withdrawal-file loader, duplicate source IDs, BO3/BO5 completeness, cancellations, event/prediction consistency and coupon settlement.

### Remaining P0 work
- PR #251: production provider-role migration artifact/ADR prepared only. No production SQL, credentials, Hyperdrive, Worker or secret changes. Requires fresh snapshot, restore rehearsal, branch protection, production-equivalent rehearsal, measured connection baseline, review and explicit production rollout approval.
- PR #252: production User API 42501 remediation prepared only. No production changes. Depends on P0-C gates and authenticated E2E verification.
- Production remains untouched by the staging work.

### Next plan work after P1
1. Complete the manual isolated staging refresh and resolve the single incomplete-score event only after source confirmation.
2. Integrate PR #254 into `architecture-v2` through a controlled conflict resolution; keep `main` out of this staging-only integration.
3. Continue Stage 2 / canonical market dictionary from draft PR #234. Current staging inventory: 1,911 provider alias rows, all pending; zero approved aliases, zero canonical market definitions and zero selection aliases. Do not approve ambiguous aliases or alter production ingestion.
4. Continue Stage 5 Dropping Odds monitoring after the three-hour orchestrator PR #232 is validated and merged.

### Branch topology
Latest GitHub compare on 2026-12-17 evening: `architecture-v2` is 188 commits ahead and 11 behind `main` (diverged). Do not bulk-merge or delete branches. Continue the architecture work on `architecture-v2`; promote to `main` only through reviewed, staged integration.



## 9. Follow-up audit — 2026-12-17 (current repository and Stage 2 schema check)

### Branch topology refreshed
A fresh GitHub compare reports:
- `architecture-v2` vs `main`: **188 commits ahead / 13 behind**, status `diverged`.
- `feature/canonical-market-dictionary` vs `architecture-v2`: **77 commits ahead / 16 behind**, status `diverged`.
- `fix/staging-official-results-refresh` vs `architecture-v2`: **60 commits ahead / 11 behind**, status `diverged`.

These branches must not be merged wholesale. In particular, the canonical-market branch contains a substantial research/migration change set but is not a clean fast-forward of the current architecture branch. Integrate only after a controlled rebase/conflict review and fresh CI.

### Stage 2 — read-only audit of isolated Neon staging
Target checked: project `billowing-breeze-37306871`, branch `br-green-river-bhcbm40k` (`user-api-staging-isolated-2026-12-16`), database `neondb`. All checks in this section were SELECT/catalog reads only.

Observed inventory:
- `provider_market_aliases`: 1,911 rows.
- `canonical_markets`: 0 rows.
- `provider_selection_aliases`: 0 rows.
- `canonical_selections`: 6 approved generic IDs: DRAW, EXACT_SCORE, OVER, PARTICIPANT_A, PARTICIPANT_B, UNDER.
- No non-NULL canonical market references on `tennis_event_markets`, and no non-NULL canonical selection references on `tennis_event_outcomes`.
- All 1,911 market aliases remain pending; none is approved.

Schema drift found between the current migration file on `feature/canonical-market-dictionary` and the staging schema:
1. Staging has `canonical_market_id`, `canonical_line`, `canonical_subject_player_id` on both market tables.
2. Staging outcome tables currently have `canonical_selection_id` and `canonical_selection_value`, but are missing `canonical_subject_player_id` and `canonical_line` on both `tennis_event_outcomes` and `betfan_catalog_outcomes`.
3. Staging has the old `canonical_markets_check`, whose set-period branch does not explicitly reject NULL `period_number`; the intended named hardening constraint `canonical_markets_period_number_ck` is absent.
4. Staging has a unique identity index on `provider_selection_aliases` including provider, market type context, source selection ID/name and mapping version. The currently inspected migration file does not create that index.
5. Staging contains six canonical selection IDs, while the currently inspected migration file's seed list contains seven, including `PLAYER_SET_HANDICAP`.

This is a schema/version mismatch, not evidence that the staging migration is safe to rerun as-is. Reconcile the migration into one authoritative, idempotent revision and test both fresh-install and upgrade paths before applying it. No DDL or data changes were made during this audit.

### Stage 2 — application integration gap
The inspected `workers/shared/market-catalogue.ts` still classifies four approved market kinds through label/kind heuristics (`match_winner`, `total_sets`, `correct_score`, `total_games`). The canonical dictionary tables and provider alias review queue are not yet the runtime source of truth for cross-provider mapping in this code path. This classifier may remain a fail-closed ingestion filter, but it does not by itself satisfy canonical market normalization.

Required next work:
- Keep the separation between market identity, line, selection, player subject, period and settlement profile.
- Add a deterministic resolver that uses approved provider alias + source market type/code + contract-defining specifier signature; unresolved or ambiguous aliases must remain pending and must not be guessed from fuzzy labels.
- Make selection alias lookup market-context-aware.
- Ensure player totals, handicaps, exact match set scores, individual set game scores, and provider-specific retirement settlement variants remain distinct contracts where the evidence requires it.
- Reconcile and test the migration before any staging schema change; do not approve aliases or alter production ingestion during this phase.

### P1 remains PARTIAL
The staging-only official results workflow still requires a manual `workflow_dispatch` with explicit confirmation and verified staging secret/branch variables. The connected GitHub actions available in this session do not expose workflow dispatch. No claim of a successful manual refresh is made. Do not settle the one-set BO3 event described in section 8 without an official complete result.

### Immediate execution order
1. Keep production untouched.
2. Resolve the staging official-results manual dispatch when an operator with GitHub Actions dispatch access is available; then run the documented consistency checks.
3. Reconcile the canonical dictionary migration and add fresh-install/upgrade tests on an isolated disposable branch when branch capacity permits.
4. Rebase/integrate the dictionary implementation into `architecture-v2` only after reviewing the 77-ahead/16-behind divergence.
5. Implement approved-alias runtime resolution and admin review/approval workflow; retain fail-closed behavior.



## 10. Canonical market dictionary migration reconciliation — 2026-12-17

### PR #256 opened against architecture-v2
Draft PR: https://github.com/nocturneONS/predyktor/pull/256
Branch: `fix/canonical-market-dictionary-reconciliation`
Base: `architecture-v2`
Head at CI completion: `91e155c9b91f0e62e5e634246c3b94fecc5aca59`.

Changes:
- Added the canonical dictionary base migration to the architecture branch, including the unique provider-selection alias identity index.
- Added a separate rerunnable reconciliation migration for the observed staging drift.
- Added missing outcome-level `canonical_subject_player_id` and signed `canonical_line` fields, selection FKs, and lookup indexes.
- Added the `PLAYER_SET_HANDICAP` generic selection seed.
- Removed only the identified permissive legacy `canonical_markets_check`; enforce set periods 1–5 and reject NULL period numbers.
- Added a preflight that aborts if provider-selection alias identity duplicates exist; no rows are deleted or auto-selected.
- Added fresh-install and legacy-staging-upgrade tests using an ephemeral PostgreSQL 16 CI service.

CI on head `91e155c9b91f0e62e5e634246c3b94fecc5aca59`:
- Database migration CI: PASS — run 50160758123.
- Cloudflare Workers CI: PASS — run 50160758044.
- Strategy pick rules tests: PASS — run 50160757802.
- Official settlement unit tests: PASS — run 50160757772.

The first PR commit exposed a test-isolation issue: the new destructive migration test was auto-discovered by unrelated Python test workflows without a DB URL. It now skips when the dedicated migration DB URL is absent and refuses to run unless the database name includes `migration_test`. The follow-up CI runs are green.

PR remains DRAFT / OPEN, unmerged and undeployed. No Neon migration was executed. Production is unchanged.

### New market alias inventory from isolated staging (read-only)
Target remains `br-green-river-bhcbm40k`. Counts:
- Betclic: 508 aliases (all pending).
- Betfan: 1,388 aliases (all pending).
- eFortuna: 2 aliases (all pending).
- LVBet: 9 aliases (all pending).
- STS: 1 alias (pending).
- Superbet: 3 aliases (all pending).
- Total: 1,911 pending; 0 approved.

Important distinctions:
- Betclic `player_total_games` and `player_to_win_set` each produce many player-named aliases (248 and 219 respectively); player name is a subject dimension, not a different canonical market family.
- Betfan `-2564`/`-2565`, `-2570`/`-2571`, `-8027`/`-8028`, etc. similarly include many player-specific labels. Do not generate a different canonical market ID for each player.
- Betclic source type IDs distinguish first-set markets and player props from match markets. LVBet `3500` is first-set total games; `16165` is player total games; neither is match total games.
- eFortuna has two different match-winner source types in this inventory: `ufo:mtyp:0x-01` includes retirement-refund wording; `ufo:mtyp:0x-3t` describes a conditional refund after a 1:2 loss. The latter remains explicitly excluded from the agreed mapping scope; settlement variants must never be merged based on similar display names.
- Provider alias records currently have empty `source_specifier_signature` in the sampled inventory. Before approving mappings, verify that provider type ID + market kind is sufficient for the source contract, and capture contract-defining specifiers where necessary. Line and selection remain separate from market identity.

### Stage 2 implementation rule reaffirmed
The product-owner mapping scope from the earlier research is limited to five families:
1. `MATCH_WINNER`
2. `MATCH_TOTAL_GAMES`
3. `MATCH_TOTAL_SETS` (O/U and EXACT_COUNT remain separate contract variants)
4. `MATCH_SET_HANDICAP`
5. `MATCH_CORRECT_SCORE`

First-set markets, game handicaps, player totals and miscellaneous props remain outside this scope. The next implementation step is a fail-closed resolver keyed by provider, source market type/code and contract-defining specifier signature, with participant identity and line stored separately. Alias names may be evidence, but fuzzy label matching must not approve or join markets.

### Remaining gates
- Do not apply PR #256 migrations to Neon until reviewed and explicitly approved for isolated staging.
- Do not approve the 1,911 pending aliases in bulk.
- P1 official-results refresh remains partial until the manual isolated-staging workflow dispatch and consistency checks are completed.
- Do not merge the divergent `feature/canonical-market-dictionary` branch wholesale into `architecture-v2`.



## 11. Runtime resolver permission audit — 2026-12-17

A further read-only privilege check on isolated staging found that the six actual provider roles (`predyktor_sts_ingest`, `predyktor_betfan_ingest`, `predyktor_efortuna_ingest`, `predyktor_lvbet_ingest`, `predyktor_superbet_ingest`, `predyktor_betclic_ingest`) had **no SELECT privilege** on the canonical market dictionary or provider alias tables. They therefore could not perform the planned runtime resolver query under their least-privilege identity.

PR #256 was extended to grant these six roles SELECT-only access to:
- `canonical_markets`
- `canonical_selections`
- `canonical_settlement_profiles`
- `provider_market_aliases`
- `provider_selection_aliases`

The grant blocks are conditional on role existence, because role provisioning is environment-specific and may happen separately. No INSERT/UPDATE/DELETE privileges are granted by these blocks. The migration test now creates the six roles in the ephemeral PostgreSQL fixture and verifies SELECT is granted while INSERT/UPDATE/DELETE remain denied for the dictionary and market alias tables.

Latest PR head: `2941620f514826455c56d749e0707be585a6a434`.
Latest CI at this head:
- Database migration CI: PASS — run 50161264819.
- Strategy pick rules tests: PASS — run 50161264806.
- Official settlement unit tests: PASS — run 50161264781.
- Cloudflare Workers CI: PASS — run 50161265021 (TypeScript validation, Worker unit tests, isolated Wrangler config validation and workflow YAML validation).

This permission audit and the added grants are still in the unmerged draft PR. No grants were applied to Neon by this chat session.



## 12. Fail-closed runtime alias resolver — 2026-12-17

PR #256 now also contains:
- `workers/shared/canonical-market-resolver.ts`
- `workers/shared/canonical-market-resolver.test.ts`

Resolver guarantees:
- Market lookup is scoped by provider and exact source type/code/name identity plus exact contract-defining specifier signature.
- Selection lookup is scoped by provider and source market type, then exact source selection ID or normalized label.
- Latest mapping version wins for each exact source alias identity; an older approved version cannot override a newer pending/rejected/deprecated review.
- Both alias status and canonical dictionary definition status must be `approved`.
- If a type/code group contains pending or rejected latest aliases, resolution fails closed unless an exact normalized source name selects a single approved alias.
- Multiple canonical IDs return `ambiguous`; no first-row choice, fuzzy matching or automatic approval is used.
- Market line and outcome selection/participant/signed-line remain separate dimensions; the resolver only identifies canonical IDs.

A read-only execution of the resolver's aggregate SQL against isolated staging `br-green-river-bhcbm40k` passed:
- Betclic `total_games` sample: one matching alias row, one unresolved/pending, zero approved canonical IDs — expected `unmapped`.
- Betclic selection sample: zero matching selection aliases — expected `unmapped`.
No staging writes were made.

### Final CI for PR #256
Head: `b035b550a9a69d75bba129be3f243f34384271a9`.
All five validation workflows passed:
- Database migration CI: 50162008803.
- Cloudflare Workers CI: 50162008774.
- Strategy pick rules tests: 50162008785.
- Official settlement unit tests: 50162008776.
- User API/admin staging validation and Worker dry-run: 50162008967. The deploy job was skipped.

PR #256 remains DRAFT / OPEN, unmerged and undeployed. It currently has schema migration + resolver foundation, but it does not yet wire the resolver into six provider sync paths, and no market alias has been approved. Next implementation stage should be the controlled alias review/approval workflow and then batched provider-sync integration; do not activate comparisons until approved aliases and selection/settlement mappings are verified.

No database migration, privilege grant, Worker deploy, or alias approval was performed against Neon during this work.
