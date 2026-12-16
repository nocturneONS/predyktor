# Canonical market catalogue — inventory and design baseline

Date: 2026-12-16  
Status: discovery complete for the current staging snapshot; schema design is a proposal, not yet deployed.  
Branch: `feature/canonical-market-dictionary` (based on `architecture-v2`).

## Safety boundary

- All database inspection in this report was read-only against the isolated Neon staging branch `br-green-river-bhcbm40k`.
- No production database, production Worker, production secret, historical odds row, or provider mapping was changed.
- No market aliases have been automatically approved or merged.
- Counts below are a point-in-time staging snapshot, not a guarantee of current live catalogue coverage.

## 1. Existing implementation versus the required dictionary

The current shared `workers/shared/market-catalogue.ts` is a fail-closed allowlist/classifier for four display/ingestion classes:

- `match_winner`
- `total_sets`
- `correct_score`
- `total_games`

Provider syncs store the original provider IDs, names and specifiers, plus `approved_market_kind` / `approved_selection` markers. This controls which markets are surfaced, but it does **not** create a stable cross-bookmaker identity.

The current schema has no `canonical_market_id`, no canonical selection identifier, no provider market-alias approval queue, and no market settlement-profile dictionary. The existing `provider_result_aliases` table is for player/tournament/city aliases only; its CHECK constraint does not permit market aliases.

Relevant current storage:

- Shared provider path: `tennis_event_markets` → `tennis_event_outcomes` → `tennis_event_odds_history`.
- BETFAN also has a separate catalogue path: `betfan_catalog_markets` → `betfan_catalog_outcomes` → `betfan_catalog_odds_current/history`.
- `tennis_event_markets` retains provider event ID, provider market ID, source type ID, source names, source kind, specifiers and source metadata.
- BETFAN catalogue stores `game_type`, `game_name`, `argument` and raw payload separately.

Conclusion: retain the existing allowlist as an ingestion/publication filter, but introduce a distinct canonical dictionary and explicit provider mappings. Do not overload `approved_market_kind` as a cross-bookmaker identifier.

## 2. Provider inventory — isolated staging snapshot

| Provider | Provider event links | Shared market rows | Distinct source type IDs | Distinct source labels | Shared outcomes |
|---|---:|---:|---:|---:|---:|
| Betclic | 303 | 6,351 | 36 | 503 | 16,534 |
| Betfan | 349 | 8,180 | 36 | 819 | 20,218 |
| eFortuna | 357 | 642 | 2 | 2 | 1,284 |
| LVBet | 358 | 2,194 | 6 | 9 | 4,408 |
| STS | 394 | 387 | 1 | 1 | 774 |
| Superbet | 392 | 2,308 | 3 | 3 | 4,616 |
| **Total** | **2,153** | **20,062** | — | — | **47,834** |

BETFAN's separate catalogue tables contained 1,433 market rows across 188 events in this snapshot. Its separate catalogue exposed six observed `game_type` codes in the queried data: `6`, `174`, `47`, `42`, `-2970`, `-2564`, `-2565` (the final two are player-specific totals). This separate path must receive the same canonical mapping treatment as the shared tables.

Important interpretation:
- Betclic and Betfan have many distinct source labels because player-specific market names embed player names. Raw label count is not the number of semantic market families.
- STS's one observed source type ID in this snapshot is a coverage observation, not proof that STS offers only one tennis market.
- The counts reflect the rows currently present in this staging copy and may include a mixture of source catalogue coverage and already-filtered ingestion.

## 3. Confirmed source examples and candidate semantic families

The following are observed source examples, not yet approved aliases.

### Match winner

| Provider | Source type ID | Source label |
|---|---|---|
| Betclic | `match_winner` | Zwycięzca meczu |
| Betfan | `6` | Zwycięzca |
| eFortuna | `ufo:mtyp:0x-01` | Zwycięzca meczu (krecz=zwrot) |
| eFortuna | `ufo:mtyp:0x-3t` | Zwycięzca meczu (zwrot jeżeli przegra 1:2 w setach) |
| LVBet | `4162` | Zwycięzca meczu |
| STS | `259` | Zwycięzca meczu |
| Superbet | `521` | Zwycięzca |

The two eFortuna codes are **not interchangeable** without settlement analysis. One explicitly describes retirement as a refund; the other describes a refund for a 1:2 set defeat. They must not be collapsed into one contract merely because both labels contain “Zwycięzca meczu”.

### Total games

| Provider | Source type ID | Source label | Line / selection evidence |
|---|---|---|---|
| Betclic | `total_games` | Łączna liczba gemów | Separate `specifiers.line`; Poniżej / Powyżej |
| Betfan | `47` | Liczba gemów | Separate `specifiers.line`; Poniżej / Powyżej |
| LVBet | `4436` | Mecz - Suma Gemów | Separate `specifiers.line` |
| Superbet | `1002` | Liczba gemów | `special_bet_value` / `specifiers.total`; Poniżej / Powyżej |

Betfan also exposes `-2970` — “1. set - liczba gemów”. This is a different period/scope from match total games and must map to a distinct canonical market (for example `TOTAL_GAMES_SET` with `period_number=1`), not `TOTAL_GAMES_MATCH`.

### Total sets

| Provider | Source type ID | Source label |
|---|---|---|
| Betclic | `total_sets` | Liczba setów |
| Betfan | `174` | Liczba setów |
| LVBet | `5292` | Mecz - Suma setów |
| Superbet | `2392` | Liczba setów |

Observed lines include 2.5, 3.5 and 4.5. The applicability of 3.5/4.5 depends on match format (e.g. BO5) and must remain part of validation, not be inferred from label text alone.

### Correct score

| Provider | Source type ID | Source label / outcomes |
|---|---|---|
| Betclic | `exact_set_score` | Wynik w setach; outcomes such as 0-2, 1-2, 2-0, 2-1 |
| Betfan | `42` | Dokładny wynik; outcomes such as 0:2, 1:2, 2:0, 2:1 |
| LVBet | observed approved class `correct_score` | Exact source type code still requires a focused raw-row extraction |

Set-specific correct-score markets are separate. Examples include Betclic's `set_correct_score` (“Dokładny wynik - 1. set”) and Betfan's `-2930` (“1. set - dokładny wynik”). They must not be mapped to match correct score.

## 4. Source adapter evidence

The inspected provider adapters preserve source IDs and source metadata, but the shared catalogue currently classifies primarily by normalized labels and generic kind:

- Betclic parses protobuf market/selection names and derives a provider-specific `marketTypeId`; source identity must be retained when mapping.
- BETFAN uses numeric `game_type` codes and source `game_name` / `argument`; its player-total codes `-2564` and `-2565` are distinct source codes and carry player-specific meaning.
- LVBet exposes `markets_class_id`, `name`, `markets_group` and `line`; its “Mecz - …” prefix contains useful scope information.
- STS exposes source market ID and line ID separately; both should be retained, and line ID is not a canonical market identity.
- Superbet exposes market ID plus per-line UUID/code and metadata; the UUID is a source instance identifier, not the canonical market ID.
- eFortuna uses `ufo:mtyp:…` market type IDs and explicit source descriptions; its settlement text is material and must not be discarded.

## 5. Proposed canonical identity model

A canonical market identifies the **contract**, not the provider's label and not one particular line/selection.

Minimum identity dimensions:

1. Sport and discipline (tennis singles initially).
2. Market family (winner, total, handicap, correct score, odd/even, player prop, combination, etc.).
3. Scope (whole match, set, game, player).
4. Period/set number where applicable.
5. Settlement profile / material settlement conditions (retirement, walkover, abandoned match, 1:2 set refund, tie-break treatment, etc.).
6. Other contract-defining parameters that change the meaning of the bet.

Keep these as separate dimensions:
- **Line**: numeric value such as 22.5; not embedded in the canonical market name/ID.
- **Selection**: e.g. Over, Under, player A, player B, exact score; not embedded in the canonical market ID.
- **Provider source identity**: provider code, source market ID, source label, source specifiers and raw payload remain available for audit.

Proposed logical entities (names are provisional):

- `canonical_markets`: stable `canonical_market_id`, sport, discipline, family, scope, period type/number, settlement profile, canonical display name, status and version.
- `provider_market_aliases`: provider, provider source market code/ID, raw and normalized label, source kind, constrained specifier signature, mapped canonical ID, mapping status (`pending|approved|rejected|deprecated`), evidence, version, reviewer, timestamps and reason.
- `canonical_selections`: stable selection identifiers and semantic type (Over/Under, participant side, exact score, etc.).
- `provider_selection_aliases`: provider source outcome code/name → canonical selection, with the same review/audit lifecycle.
- Additive canonical columns on shared and BETFAN market/outcome records (or a provider-neutral normalized view): canonical market ID, normalized line, canonical selection ID, and settlement profile reference.

Mapping priority:
1. Stable provider market code + validated scope/period/settlement/specifier signature.
2. Explicit approved provider alias with the same signature.
3. Fuzzy text matching may only create a review suggestion; it must never auto-approve or merge.

Unknown/ambiguous aliases remain pending and are excluded from cross-provider comparison, Value and Dropping Odds until reviewed. Preserve raw source data and existing history.

## 6. Required non-merge tests

- Match total games 22.5 vs match total games 23.5: same canonical market family, different line values; never treat as the same contract instance.
- Match total games vs first-set total games at the same line: different canonical market IDs.
- Match total games vs player total games: different canonical market IDs.
- Total sets 2.5 vs total games 2.5: different canonical market IDs.
- Match correct score vs first-set correct score: different canonical market IDs.
- Over vs Under: same canonical market, different canonical selection IDs.
- eFortuna retirement-refund vs 1:2-refund winner contracts: distinct settlement profiles; never auto-merge.
- A provider renaming a market without changing its code/contract should reuse the approved mapping after explicit alias review.
- Unknown source code, missing period, missing line, conflicting specifiers or ambiguous selection must fail closed into pending/rejected state.

## 7. Next implementation steps

1. Complete provider-specific extraction of all source codes, labels, specifier keys and selection patterns, including focused raw payload inspection for LVBet, STS and eFortuna.
2. Finalize canonical market and settlement dimensions before writing the migration.
3. Add additive dictionary/alias tables and nullable canonical columns on an isolated Neon branch only.
4. Seed only unambiguous aliases as `pending`; approve mappings only after provider-contract evidence and tests.
5. Add adapter contract tests for all six providers and shared/BETFAN storage paths.
6. Build read-only mapping coverage/conflict report: mapped, pending, rejected, unknown and conflicting aliases per provider.
7. Only after staging validation, plan a controlled backfill and consumer migration for odds comparison, Value and Dropping Odds. No production migration without separate review and explicit release approval.

## 8. Current status

- [x] Staging provider/table inventory and first-pass source examples.
- [x] Existing schema and shared allowlist inspected.
- [ ] Full raw-code/specifier inventory for every provider.
- [ ] Settlement rules confirmed per provider and market family.
- [x] Additive canonical schema migration applied and structurally verified on isolated branch; canonical market and settlement definitions intentionally remain unseeded pending contract review.
- [ ] Provider alias mappings approved with evidence.
- [ ] Historical backfill dry-run and consumer contract tests.


## 9. Staging schema rollout — 2026-12-16

Applied `migrations/20261216_canonical_market_dictionary.sql` to isolated Neon branch `br-green-river-bhcbm40k` only. Migration commit: `81c1e87838dc93775ae7a5bcf17971326e51c687`.

Verified in staging:
- Created `canonical_settlement_profiles`, `canonical_markets`, `provider_market_aliases`, `canonical_selections`, and `provider_selection_aliases`.
- Added nullable canonical market/line/subject-player columns to both shared and BETFAN market tables.
- Added nullable canonical selection/value columns to both shared and BETFAN outcome tables.
- Verified foreign keys and lookup indexes on all four source tables.
- Seeded six generic selection identities: OVER, UNDER, PARTICIPANT_A, PARTICIPANT_B, DRAW, EXACT_SCORE.
- Zero settlement profiles, canonical markets, provider market aliases, or provider selection aliases were seeded.
- Zero historical market/outcome rows were backfilled: all canonical market/selection columns remain NULL.
- Existing provider market rows and odds history remain unchanged by the migration.

The schema is a staging-only foundation. No provider ingestion code consumes it yet; no role grants have been broadened; no production resource was changed. Before aliases are approved, finish source-contract and settlement review, then add ingestion/read-path mapping and tests.


## 10. Pending alias intake — 2026-12-16

Seeded a first-pass **pending-only** discovery queue in isolated staging from the current source rows. The insert did not assign any canonical market IDs and did not update existing market/outcome/odds rows.

| Provider | Pending aliases |
|---|---:|
| Betclic | 508 |
| Betfan (shared + separate catalogue) | 1,388 |
| eFortuna | 2 |
| LVBet | 9 |
| STS | 1 |
| Superbet | 3 |
| **Total** | **1,911** |

Post-insert verification:
- Every inserted alias has `mapping_status='pending'`.
- Every alias has a source market type ID.
- Zero aliases have `canonical_market_id` assigned.
- The queue retains provider type IDs, source codes where present, raw labels, source kind, contract-level specifier signature and observed line/argument examples in evidence.
- The 508 Betclic and 1,388 BETFAN aliases include player-specific/dynamic labels; they must be consolidated into semantic templates only after adapter/source-code review, not by naive text matching.

This is an inventory queue, not a production mapping. No alias is approved, no odds are cross-provider joined by these records, and no production data or infrastructure was touched.


## 11. Identity and alias constraints — follow-up hardening

The staging schema was tightened after reviewing the first pending-alias intake:

- Added a unique natural-identity index to `canonical_markets` over sport, discipline, family, scope, period, settlement profile and contract parameters. This prevents two canonical IDs from representing the same contract definition.
- Added a unique provider-market alias identity index including the provider type ID, source code, exact source label, source kind, contract signature and mapping version.
- Added `source_market_type_id` to `provider_selection_aliases`. Selection labels such as `1`, `2`, `Over` or `Under` can have different meanings in different market types, so selection mapping is now explicitly market-context-aware.
- Added a unique provider-selection alias identity index including market type context and mapping version.
- Verified all three indexes and the new selection context column on isolated staging.
- The existing 1,911 market aliases remain pending; no canonical market IDs were assigned.


## 12. Initial official settlement evidence (research only)

The following official/public sources demonstrate why settlement must be part of the market contract identity. This is not yet a complete terms audit; no provider mapping is approved from this evidence alone.

- **STS** — its tennis help page states that markets already unconditionally decided before interruption are settled, while unresolved markets are returned at 1.00: https://pomoc.sts.pl/tenis/
- **BETFAN** — its current internet betting regulations, section 3.8.10, state that interrupted tennis matches (including retirement) are void except markets already definitively settled; section 3.8.19 gives an example where a completed first set remains valid after a retirement in the second set: https://storage.betfan.pl/regulations/RegulamininternetowychzakadowwzajemnychBETFAN.pdf#page=21
- **LVBet** — its tennis rules page describes voiding bets after an unfinished match due to retirement/injury/disqualification, except markets unconditionally settled before interruption: https://lvbet.pl/blog/tenis-zasady-gry/
- **Superbet** — official tennis communication NR 01/2023 (dated 31.07.2026) says unresolved bets are cancelled on an interrupted match, but also preserves bets that have become mathematically determined; it specifies that tie-break and match tie-break count as one game and match tie-break as a third set: https://www.superbet.pl/wiki/oficjalny-komunikat-nr-01-2020
- **eFortuna** — current match offer pages expose distinct contracts “Zwycięzca meczu (krecz=zwrot)” and “Zwycięzca meczu (zwrot jeżeli przegra 1:2 w setach)”; the labels themselves prove these are not one interchangeable market: https://www.efortuna.pl/zaklady-bukmacherskie/tenis/atp-challenger/m-atp-chall-soma-bay-singiel/makk-p-sciahbasi-m and https://www.efortuna.pl/zaklady-bukmacherskie/tenis/atp-challenger/m-atp-chall-trnava-singiel/sperle-j-young-g

Still to verify from current Polish official terms / source contracts:
- Betclic tennis settlement conditions and any market-specific exceptions.
- eFortuna exact meaning and settlement of every observed `ufo:mtyp` code; its separate help content also documents a “krecz=brak zwrotu” winner variant, so code-level identity must be checked against the live offer rather than inferred from a generic rule.
- The full market-specific settlement profile for all source codes, including tie-break treatment and mathematically determined totals/handicaps.
