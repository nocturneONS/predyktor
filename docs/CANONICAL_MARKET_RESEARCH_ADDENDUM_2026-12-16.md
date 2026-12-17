# Canonical tennis market dictionary — research addendum

Date: 2026-12-16  
Branch: `feature/canonical-market-dictionary`  
Status: research findings only; no alias approvals, ingestion changes, backfill, or production changes.

## 1. User-confirmed market scope

Only these five whole-match tennis market families are in scope:

1. Match winner.
2. Match total games.
3. Match total sets.
4. Match set handicap.
5. Exact match score (set score).

Exclude all first-set/period-specific markets, game handicaps, player props, player game totals, tournament outrights, and other markets.

For eFortuna, explicitly exclude source type `ufo:mtyp:0x-3t`. Do not create a provider alias, canonical market, or settlement profile for it.

## 2. Exact number of sets and its Over/Under equivalents

The user explicitly requires exact-count offers to participate in the common total-sets model even when a bookmaker does not offer Over/Under. Examples:
- In BO3, exactly 3 sets corresponds to Over 2.5; exactly 2 sets corresponds to Under 2.5.
- In BO5, exactly 3 sets corresponds to Over 2.5, Under 3.5, Under 4.5 and Under 5.5; exactly 4 sets corresponds to Over 2.5, Over 3.5, Under 4.5 and Under 5.5; exactly 5 sets corresponds to Over 2.5, Over 3.5, Over 4.5 and Under 5.5.

The source contract must nevertheless be preserved as `EXACT_COUNT` with integer `N`. Do not rewrite the provider's exact-count price as an O/U price or invent an O/U line that the bookmaker did not offer. Instead, normalize its selection into a deterministic set of equivalent result predicates for comparison and settlement.

### Result-predicate matrix

| Format | Exact count | Equivalent O/U predicates |
|---|---:|---|
| BO3 | 2 | Under 2.5 |
| BO3 | 3 | Over 2.5 |
| BO5 | 3 | Over 2.5; Under 3.5; Under 4.5; Under 5.5 |
| BO5 | 4 | Over 2.5; Over 3.5; Under 4.5; Under 5.5 |
| BO5 | 5 | Over 2.5; Over 3.5; Over 4.5; Under 5.5 |

This is a mapping of the *winning match-result set*, not a claim that the source exact-count contract and each O/U contract have interchangeable prices or settlement rules. In particular, retirement/abandonment can affect settlement differently; keep settlement profile separate and only compare contracts with compatible settlement treatment.

### Recommended representation

- Canonical family: `MATCH_TOTAL_SETS`.
- Contract variant: `OVER_UNDER` or `EXACT_COUNT`.
- O/U selection: `OVER` / `UNDER` plus numeric line.
- Exact-count selection: `EXACTLY_N_SETS` plus integer `N`.
- Match format: `BO3` / `BO5` (or a validated maximum-set count).
- Derived result predicates: a normalized list of `{ relation: OVER|UNDER, line: decimal }` generated from exact count + match format.

For cross-bookmaker matching, compare the derived winning-result predicates and settlement profile, but retain original contract variant, source line and provider selection ID. An exact-count price must never be shown or stored as if it were the bookmaker's O/U price.

## 3. Newly confirmed provider/source evidence from isolated staging

The following IDs and counts are from the current isolated staging snapshot `br-green-river-bhcbm40k`; they are not a complete catalogue of each bookmaker's live offer.

### Match set handicap

| Provider | Source type ID | Source label | Observed line(s) / rows |
|---|---|---|---|
| Betclic | `sets_handicap` | Handicap setowy | 1.5; 234 market rows |
| Betfan | `-2572` | Handicap setowy | +1.5, -1.5, +2.5, -2.5; 536 market rows total |

Important exclusions:
- Betclic `games_handicap` and Betfan `-2560` are **game** handicaps, not set handicaps.
- Betclic `other:1-set-handicap-w-gemach` / `other:2-set-handicap-w-gemach` and Betfan `-2929` are first-set game handicaps, not match set handicaps.
- These must not be mapped to `MATCH_SET_HANDICAP`.

### Total sets

| Provider | Source type ID | Source label | Observed offers |
|---|---|---|---|
| Betclic | `total_sets` | Liczba setów | O/U 2.5 |
| Betclic | `total_sets_exact` | Liczba setów | Exact outcomes 2, 3 |
| Betfan | `174` | Liczba setów | O/U 2.5, 3.5, 4.5 |

The exact-count Betclic type is a confirmed separate source contract variant. Do not collapse it into O/U at ingestion time.

### Exact match score

| Provider | Source type ID | Source label / outcomes |
|---|---|---|
| Betclic | `exact_set_score` | Wynik w setach; BO3 outcomes 0-2, 1-2, 2-0, 2-1 |
| Betfan | `42` | Dokładny wynik; set-score outcomes |
| LVBet | `10339` | `set betting` / Dokładny wynik meczu; outcomes 0-2, 1-2, 2-0, 2-1 |

Set-specific correct-score source types remain excluded.

## 4. Public provider documentation / live-offer checks

- **STS official tennis help** documents match winner, exact number of sets, exact match score, and match set handicap. It defines set handicap as a whole-match set handicap. Source: https://pomoc.sts.pl/tenis/
- **eFortuna current tennis help** (updated 02/12/2026) documents exact match score for BO3 and BO5, match game handicap, match total games, and exact number of sets. Source: https://pomoc.efortuna.pl/article/18080
- **eFortuna live match offer** observed on 01/12/2026 includes match set handicap, exact match score, exact number of sets, and a distinct winner contract marked retirement-refund. The `ufo:mtyp:0x-3t` winner variant is excluded per product scope and must not be mapped. Source: https://www.efortuna.pl/zaklady-bukmacherskie/tenis/atp-challenger/m-atp-chall-soma-bay-singiel/makk-p-sciahbasi-m
- **Superbet public tennis market guide** documents match winner, set handicap, total games/sets Over-Under, and exact set score. Source: https://superbet.pl/wiki/jak-typowac-tenisa-ziemnego
- **LVBet public tennis guide** documents match/set/game handicaps, Over/Under and exact match score. Source: https://lvbet.pl/blog/jak-obstawiac-najwazniejsze-turnieje-tenisowe/

The public pages confirm product-level availability, but they do not disclose the source market type IDs used by the provider APIs. Those IDs still need to be extracted from live adapter payloads or current provider catalogues.

## 5. Remaining provider-code and selection-decoding gaps

**Read-only cross-check against persisted isolated-staging rows (17.12.2026; query limited to `tennis_event_markets` / outcomes):**

- **STS:** the persisted snapshot contains only market type `259` (387 events); it does not contain persisted rows for `265`, `268`, `479` or `285`. For the 387 persisted winner markets, outcome ID `4` matched provider event payload participant `H` in 387/387 cases, and outcome ID `5` matched participant `A` in 387/387 cases. This decodes the winner-market selection IDs relative to the provider's own A/H fields; it does not imply that provider A/H equals the canonical database's player_a/player_b ordering. The other market IDs remain supported by the earlier live diagnostic preview only, not by persisted rows in this staging snapshot.
- **LVBet:** persisted market IDs are `4162` (winner), `4436` (match total games), `5292` (match total sets), and `10339` (exact match score; 10 event rows, with selections `2-0`, `2-1`, `0-2`, `1-2`). The same snapshot also contains `3500` (“1 Set - Suma gemów”; set scope) and `16165` (player total games, including first-set player totals); neither may be collapsed into match total games. No persisted `3322` rows were found. The two whole-match set-handicap lines under `3322` remain a separate live diagnostic observation and must not be described as persisted staging coverage.
- **eFortuna:** persisted shared rows currently contain `0x-01` (353 market rows) and `0x-3t` (289 market rows) only. The other source IDs in the live diagnostic preview are not represented in this persisted snapshot.
- **Superbet:** persisted shared rows currently contain `521`, `1002`, and `2392`; the other market IDs in the live diagnostic preview are not represented in this persisted snapshot.

This is a storage-coverage cross-check, not evidence that the providers do not offer the absent markets. Keep the distinction between persisted staging evidence and ephemeral live-preview evidence explicit. No market aliases are approved by this check.

**Additional official eFortuna contract evidence (17.12.2026):** eFortuna's official “ABC Gracza: tenis” page documents a separate market named “Zwycięzca spotkania (krecz=brak zwrotu)”. It states that selection `1`/`2` refers to the first/second participant in the offer and that interruption (e.g. injury) does not result in a refund ([official eFortuna help](https://pomoc.efortuna.pl/article/abc-gracza-sporty-walki/1240)). This is semantically distinct from the observed `ufo:mtyp:0x-01` contract labelled “krecz=zwrot”. The current staging sample does not identify the source type ID for this no-refund variant. Do not infer its ID, do not map it to `0x-01`, and do not use the explicitly excluded `ufo:mtyp:0x-3t` as a substitute. Keep this contract unmapped until its own source ID and full selection payload are captured.

1. **eFortuna**: live staging preview confirms all required families except a separate O/U total-sets offer: `0x-01` winner, `0x-04` match total games, `0x-03` match set handicap, `0x-0a` exact number of sets, and `0x-0c` exact match score. The explicitly excluded `0x-3t` remains excluded. `0x-0b` is parity of total games, not an O/U line, so it is also out of scope.
2. **STS**: live preview confirms `259` match winner, `265` match set handicap, `268` match total games, `479` match total sets O/U and `285` exact match score. Raw market definition `B.S.3.m[285].o` maps exact-score selection IDs: `1157` → 2:0, `1158` → 2:1, `1159` → 1:2, `1160` → 0:2. The STS parser now resolves selection names from the market definition rather than displaying numeric IDs. `293` is first-set winner, not match winner.
3. **Superbet**: read-only raw event preview confirms `521` winner, `1002` total games, `2392` total sets O/U, `200776` set handicap, `237052` exact match score and `237050` exact number of sets. The exact-count market exposes selections for exactly 2 and exactly 3 sets. The separate `232690` proposition “third set will be played” is not an exact-count market and is not mapped yet.
4. **LVBet**: `4162` (winner), `4436` (total games), `5292` (total sets), `10339` (exact match score) and `3322` (set handicap) are confirmed. A staging-only diagnostic probe now exposes the adapter's `marketTypeId` and raw `markets_class_id`; two whole-match set-handicap lines were observed with two selections each.
5. **Betclic**: the adapter normalizes `match_winner`, `total_games`, `total_sets`, `total_sets_exact`, `sets_handicap` and `exact_set_score`. These are adapter-level `marketTypeId` values derived from source market names/outcomes, not raw numeric provider type IDs. The live preview confirms the five in-scope families and distinct exact-count selections.
6. **Betfan**: `6` (winner), `47` (total games), `174` (total sets), `-2572` (set handicap) and `42` (exact score) are confirmed in the shared market table. The separate BETFAN catalogue path currently contains only a subset of those families in this snapshot.

### Current classifier gap

The shared `workers/shared/market-catalogue.ts` currently recognizes only four approved kinds: winner, total sets O/U, correct score and total games O/U. It does not define set handicap or exact-count sets. It also recognizes O/U sides primarily from words such as “Powyżej/Poniżej”; STS uses `+` / `-` selections. Labels such as eFortuna/STS “Dokładny wynik” are not currently covered by the exact-score label matcher. These are ingestion/classifier gaps, not evidence that the providers lack those markets. Do not patch the allowlist until the semantic mapping has been reviewed.

No absence in the current staging snapshot should be interpreted as proof that a provider does not offer a market. The shared table reflects ingest/filter coverage, not necessarily every live provider market.

## 6. Next research / implementation sequence

**STS official settlement/selection semantics verified (17.12.2026):** the official tennis help defines match set handicap as a whole-match set handicap and gives `1 (-1.5)` as subtracting 1.5 sets from the first-listed participant. For match total games, it defines `-19.5` as at most 19 games and `+19.5` as at least 20 games. Source: https://pomoc.sts.pl/tenis/. This confirms the public-facing meaning of the signs, but it does not by itself prove how every raw API outcome ID is ordered in each event. The STS adapter preserves source IDs and reads outcome labels from the live row or market definition; it does not yet convert these into canonical participant-side/OVER-UNDER values. Keep aliases pending until a raw market-265/479 payload is tested against the event's participant order.

1. Verify the raw STS market-265/479 outcome IDs and event participant ordering; the public-facing sign semantics are now documented, but API-level orientation remains untested.
2. Confirm LVBet signed-line orientation against the participant order and settlement profile; source class `3322` is now confirmed.
3. Confirm eFortuna, STS and Superbet settlement profiles for retirement/interruption separately from market-family identity. Explicit eFortuna “krecz=zwrot” labels can be recorded as source evidence; do not infer identical rules for other markets or providers.
4. Verify participant-side orientation and signed-line parsing for set handicap for each provider.
5. Keep aliases pending until the user reviews semantic proposals; do not seed canonical definitions or backfill odds.
6. Only after approval, extend the shared classifier and adapter tests for set handicap, exact-count sets, O/U result settlement and the negative market exclusions.

## 7. Additional raw-source verification — isolated staging

Focused, read-only inspection of the isolated staging snapshot confirmed the following provider type IDs and raw selection formats. Counts below are distinct market rows unless stated otherwise.

| Provider | Market family | Source type ID | Distinct markets | Raw selection format / notes |
|---|---|---:|---:|---|
| eFortuna | Match winner | `ufo:mtyp:0x-01` | 353 | Outcomes `1` / `2`; outcome raw payload carries `longName` player and option type ID |
| STS | Match winner | `259` | 387 | `line_id=1`; outcome raw payload carries source event/market IDs and price key |
| LVBet | Match winner | `4162` | 358 | Player-name outcomes |
| LVBet | Exact match score | `10339` | 10 | Source label `set betting`; four possible BO3 scores; source outcomes `0-2`, `1-2`, `2-0`, `2-1` |
| LVBet | Match total games | `4436` | 1,187 | `specifiers.line`; outcome labels `Poniżej/Powyżej (line)` |
| LVBet | Match total sets | `5292` | 307 | `specifiers.line=2.5`; outcome labels `Poniżej/Powyżej (2.5)` |
| Superbet | Match winner | `521` | 382 | `preselected` market; outcome metadata includes participant identity |
| Superbet | Match total games | `1002` | 1,552 | `special_bet_value`, `specifiers.total`, line code and per-line UUID; outcome metadata carries Over/Under |
| Superbet | Match total sets | `2392` | 374 | Same Superbet line/UUID structure; current snapshot line 2.5 |

### Set-handicap source selection evidence

- **Betclic**: `sets_handicap`, 234 distinct market rows. Market specifier line is 1.5; outcome labels carry participant name and signed handicap, e.g. `Player (+1,5)` / `Player (-1.5)`. The sign and decimal comma/dot must be normalized without losing the player identity.
- **Betfan**: `-2572`, 536 distinct market rows across lines 1.5 and 2.5 (both signs). Outcome labels carry participant name and signed handicap, e.g. `Player (+1.5)` / `Player (-1.5)`. The source market label itself changes to `Handicap setowy +1.5 / -1.5` or `-2.5 / +2.5`.
- **Important parser rule**: do not infer the participant from the order of outcomes or from the order of players in the match. Parse the participant name and signed handicap from each outcome, resolve the participant against the canonical event, then store a canonical side (A/B) and signed line. Reject the market if either selection cannot be resolved uniquely or the two sides are not symmetric.

### BETFAN separate catalogue caveat

The separate `betfan_catalog_markets` / `betfan_catalog_outcomes` path currently contains `6` (winner), `47` (total games), and `174` (total sets) in the inspected snapshot. The set-handicap `-2572` and exact-score `42` were confirmed in the shared market tables, not in this separate catalogue sample. This is a storage/ingestion coverage distinction, not proof that BETFAN lacks those markets.

### Exact-count set market evidence

- Betclic `total_sets_exact`: 235 distinct market rows; observed selections are exactly `2` and `3`.
- Store as a distinct contract variant `EXACT_COUNT`, with selection type `EXACTLY_N_SETS` and integer N. Do not fabricate an O/U line for the source contract.
- When a final match result is available, evaluate all relevant O/U lines using the result-to-line matrix in section 2. This enables settlement and result comparison without pretending that exact-count and O/U prices are interchangeable.

### Snapshot coverage warning

The current shared tables are filtered by the provider ingestion/classifier path. For STS, eFortuna, LVBet and Superbet, missing market families in these tables are not proof that the bookmaker does not offer them. Their provider adapters may filter those markets before persistence. Next work must inspect provider-specific Worker source and/or a controlled read-only live payload before deciding that a source type does not exist.

## 8. Revised next steps

1. Locate and inspect each provider Worker implementation (the orchestrator in this repository only dispatches provider-specific Workers).
2. For each of the five in-scope families, capture a minimal, redacted raw payload from a provider that currently offers it, including source type ID, market-level line/specifiers and all outcome labels/IDs.
3. Complete source ID discovery for eFortuna, STS, Superbet and LVBet, especially set handicap and exact match score.
4. Verify participant-side orientation and signed-line parsing for set handicap with both positive and negative outcomes.
5. Add adapter tests for exact-count sets and the BO3/BO5 result-to-line matrix.
6. Keep aliases pending until semantic review; no canonical definitions, odds backfill or production changes.


## 9. Live provider preview verification — 2026-12-16

All checks below were read-only previews against staging provider Workers or public offer API endpoints. No sync, database write, alias approval or production deployment was performed.

### eFortuna

Staging preview covered 15 fixtures, 448 market instances and 1,098 outcomes. Observed in-scope source types:

| Source type ID | Market | Observed selection contract | Decision |
|---|---|---|---|
| `ufo:mtyp:0x-01` | Zwycięzca meczu (krecz=zwrot) | participants 1 / 2 | include as MATCH_WINNER candidate; retirement-refund wording |
| `ufo:mtyp:0x-04` | Mecz: liczba gemów | Mniej niż / Więcej niż, e.g. 23.5 | include as MATCH_TOTAL_GAMES |
| `ufo:mtyp:0x-03` | Mecz: handicap setowy (krecz=zwrot) | participant 1/2 with signed ±1.5 | include as MATCH_SET_HANDICAP candidate; retirement-refund wording |
| `ufo:mtyp:0x-0a` | Mecz: dokładna liczba setów (krecz=zwrot) | exactly 2 / exactly 3 | include as MATCH_TOTAL_SETS / EXACT_COUNT |
| `ufo:mtyp:0x-0c` | Mecz: dokładny wynik | 0:2, 1:2, 2:1, 2:0 | include as MATCH_CORRECT_SCORE |

Additional eFortuna types deliberately excluded:
- `0x-3t`: conditional winner contract (“refund if loses 1:2”); explicitly excluded by product owner.
- `0x-0b`: total-games parity (odd/even), not a total-games O/U line.
- `0x-02`: match game handicap.
- `0x-05` / `0x-06`: player game totals.
- `0x-0d`: first-set winner / match-winner combination.
- `0x-0e`, `0x-0f`, `0x-0g`, `0x-0h`: first-set winner, first-set game handicap, first-set total games and first-set exact score.
- `0x-07`, `0x-08`, `0x-09`, `0x-0j`, `0x-0k`: player-specific set propositions / set props.

No match-total-sets O/U type appeared in this small preview sample; the exact-count market is present and in scope.

### STS

Read-only staging preview exposed these whole-match families:

| Source type ID | Source label | Contract |
|---|---|---|
| `259` | Zwycięzca meczu | winner |
| `265` | Sety - handicap | match set handicap, signed ±1.5 |
| `268` | Liczba gemów | match total games; `+` / `-` sides and half-point lines |
| `479` | Liczba setów | match total sets O/U; `+` / `-` sides |
| `285` | Dokładny wynik | exact match score; selection codes `1157`–`1160` still need decoding |

STS negative controls:
- `262`: match game handicap.
- `282`: source definition explicitly maps outcome `24` → `nieparzysta` and `25` → `parzysta`. This is total-games parity, not an O/U total-gems market; exclude it.
- `293`: first-set winner (not match winner).
- `292`: first-set / match-winner combination.
- `296`, `299`, `300`, `302`: first-set game handicap, total games, parity and exact score.
- `271` / `274`: player game totals.

The source uses participant-side labels `1` and `2` for set handicap. In live event `f3939059`, market `265` returned `1 (+1.5)` / `2 (-1.5)` and the opposite line `1 (-1.5)` / `2 (+1.5)`. Resolve `1`/`2` against the provider event's home/away participants, then map those participants to canonical event sides A/B. Do not use outcome array order. Some preview market instances were incomplete (only one selection returned); reject incomplete two-sided markets rather than manufacturing the missing side. The same fail-closed rule applies to winner markets when only one participant selection is present.

### Superbet

A read-only raw event preview confirmed:

| Source type ID | Market label | Contract / metadata |
|---|---|---|
| `521` | Zwycięzca | participant winner |
| `1002` | Liczba gemów | O/U; `specifiers.total`, `special_bet_value`, per-line UUID |
| `2392` | Liczba setów | O/U; `specifiers.total`, line 2.5 in the inspected event |
| `200776` | Handicap setowy | signed `specifiers.hcp`, per-line UUID, outcomes identify participant |
| `237052` | Dokładny wynik | exact match score; outcome text explicitly gives 2:0, 2:1, 0:2, 1:2 |
| `237050` | Dokładna liczba setów | EXACT_COUNT; outcomes explicitly “dokładnie 2 sety” / “dokładnie 3 sety” |

For `200776`, do not infer participant side from the order of selections: the outcome text names the player and includes the signed handicap. Preserve `market_line_uuid`, `special_bet_value` and `specifiers.hcp`.

The separate `232690` market (“Zostanie rozegrany 3. set”) is a yes/no proposition, not the exact-count contract. Keep it outside the approved aliases until product semantics are explicitly reviewed.

### LVBet

The read-only staging preview covered five fixtures, 139 market instances and 288 outcomes. It showed whole-match `Mecz - Handicap setowy` offers with player-named signed outcomes. A staging-only probe was extended to expose the already-parsed `marketTypeId` and raw `markets_class_id`; on match `bc:31913735`, the provider returned class ID `3322` for two set-handicap lines, each with two selections. The probe was deployed only to `predyktor-lvbet-ingest-staging` with `PROVIDER_MODE=preview` and `WRITE_ENABLED=false`. No production Worker was touched.

The known LVBet source classes remain:
- `4162`: match winner.
- `4436`: match total games.
- `5292`: match total sets.
- `10339`: exact match score.
- `3322`: match set handicap (live raw class ID confirmed).

### Implementation consequence

The raw preview confirms that several markets missing from staging persistence are available upstream. The shared classifier must be extended only after semantic approval, with:
- `MATCH_SET_HANDICAP` and signed participant-specific selections;
- `MATCH_TOTAL_SETS` contract variants `OVER_UNDER` and `EXACT_COUNT`;
- `+` / `-` O/U selection decoding for STS;
- broader exact-score label/selection decoding for eFortuna and STS;
- negative tests for parity, game handicap, first-set markets and player props.



## 10. Exact-count predicate implementation and CI — 2026-12-16

The shared market catalogue now contains a pure helper `exactSetCountPredicates(bestOf, exactCount)`. It returns all deterministic Over/Under result predicates implied by an exact-count selection:
- BO3: exactly 2 → Under 2.5; exactly 3 → Over 2.5.
- BO5: exact 3 / 4 / 5 → predicates for 2.5, 3.5, 4.5 and 5.5 thresholds.

This helper does **not** convert an exact-count bookmaker price into an O/U price. The source contract remains `EXACT_COUNT`; the derived predicates are used only for result-equivalence matching. The helper rejects impossible or fractional exact-count values.

Validation on PR #234, commit `f013507eb2014f3feeb45dc7a7d8927eec29140c`:
- Cloudflare Workers CI: success (TypeScript validation, Worker unit tests, workflow YAML).
- Staging API validation workflow: success; deployment job skipped.
- Public API validation workflow: success; production deployment job skipped.



## 11. STS exact-score source definition decoded — 2026-12-16

A dedicated, read-only STS diagnostic Worker (no Hyperdrive/database binding, `WRITE_ENABLED=false`, and `/sync` hard-disabled) exposed the raw market definition for live event `f3939059`. The provider's definition map contains:

| STS selection ID | Source definition label | Canonical exact-score selection |
|---|---|---|
| `1157` | `2:0` | `2:0` |
| `1158` | `2:1` | `2:1` |
| `1159` | `1:2` | `1:2` |
| `1160` | `0:2` | `0:2` |

This is direct source-definition evidence, not inference from odds or array order. The parser now reads `definition.o[outcomeId].n` when the price frame omits `outcome.n`, while retaining the original source selection ID and falling back to the ID only when no definition label exists.



## 12. STS total-games and set-handicap source semantics — 2026-12-16

The raw definitions for live STS event `f3939059` confirm:
- Market `479` (`Liczba setów`) is an Over/Under total-sets market. The live line is `2.5`; source selections are `+2.5` and `-2.5`, so normalize `+` to `OVER` and `-` to `UNDER`. The numeric line is supplied by `line.SP.St`.
- Market `265` (`Sety - handicap`) is whole-match set handicap. Its outcomes are participant-indexed (`1`, `2`) and carry signed handicap values, e.g. `1 (+1.5)` / `2 (-1.5)`. Map participant index to the event's home/away identity; never rely on selection order.
- Market `282` (`Suma gemów`) is **not** total-games O/U: its definition maps `24` to `nieparzysta` and `25` to `parzysta`. Exclude as odd/even total-games parity.
- No separate STS exact-count total-sets market was observed in the inspected live fixtures; market `479` is O/U. Keep searching future samples, but do not assume the provider offers exact-count sets.



## 13. Final validation and diagnostic cleanup — 2026-12-16

- PR #234 remains **Draft**: [Canonical tennis market dictionary and mapping research](https://github.com/nocturneONS/predyktor/pull/234).
- Latest validated commit: `91ce9a6f62f9175e212bd5187b34b1dec5ea9c28`.
- Cloudflare Workers CI: **success**, including TypeScript validation, Worker unit tests (including STS exact-score decoding and BO3/BO5 exact-count predicates), and workflow YAML validation.
- Staging API and public JSON API workflows passed their validation jobs; their deployment jobs were skipped. No production deployment occurred.
- Temporary STS market-debug Worker was deleted after source IDs were decoded. It had no database binding, writes disabled, and `/sync` blocked.
- LVBet staging probe now exposes `market_type_id` and `raw_markets_class_id`; confirmed set-handicap class `3322`. This is a staging-only diagnostic field addition; no production Worker changed.
- No canonical provider aliases have been approved, no odds have been backfilled, and the migration has not been applied to production.



## 14. eFortuna current offer and retirement variants — 2026-12-16

A fresh read-only staging preview covered 14 fixtures, 442 market instances and confirmed these current eFortuna families:
- `ufo:mtyp:0x-01`: `Zwycięzca meczu (krecz=zwrot)`.
- `ufo:mtyp:0x-03`: match set handicap (krecz=zwrot).
- `ufo:mtyp:0x-0a`: exact number of match sets, with selections `2` and `3`. Preserve as `EXACT_COUNT`; derive BO3 O/U predicates (2 → Under 2.5; 3 → Over 2.5).
- `ufo:mtyp:0x-04`: match total games O/U.
- `ufo:mtyp:0x-0c`: exact match score.
- `ufo:mtyp:0x-3t`: explicitly excluded by product owner (conditional refund if the selected winner loses 1:2).
- `ufo:mtyp:0x-0b`: match total-games odd/even; excluded.
- `ufo:mtyp:0x-0d`: first-set winner / match-winner combination; excluded.

The live sample did **not** contain a separate eFortuna winner type labelled `krecz=brak zwrotu`. However, eFortuna's own player-help article describes a separate `ZWYCIĘZCA SPOTKANIA (KRECZ=BRAK ZWROTU)` contract whose selected winner is not refunded after retirement. Do not merge it with `0x-01`, and do not invent its source type ID; continue looking for it in future offer samples. Source: `https://pomoc.efortuna.pl/article/abc-gracza-sporty-walki/1240`.

### eFortuna general retirement rules

The current online regulations §21(5) and §28 distinguish:
- A market already settled (e.g. a completed set) remains valid.
- A market whose condition has become mathematically determined can remain valid.
- A market whose result cannot be determined at interruption is refunded.
- §28(1)(a) explicitly lists tennis retirement/disqualification as a refund case, subject to §21 exceptions.

Official regulation: `https://api.efortuna.pl/cms-client/file/65363b3614cfa56f35ffb4be#page=21`.

The market-specific labels `krecz=zwrot` and `krecz=brak zwrotu` are source-contract distinctions and must be retained separately from the generic §21/§28 settlement rules. The source ID for the no-refund winner contract remains unconfirmed.



**ATP Next Gen Finals format rule (17.12.2026):** the official 2026 event rules define matches as best-of-five tie-break sets, with each set first to four games, a tie-break at 3-3 and No-Ad scoring ([official 2026 rules](https://www.nextgenatpfinals.com/en/event/rules-and-innovations); [2026 ATP Rulebook, section 4.04](https://www.atptour.com/-/media/files/rulebook/2026/2026-rulebook-chapter-4_world-championships_193dec25.pdf#page=23)). Therefore Next Gen ATP Finals must be treated as **BO5 for set-count and match correct-score semantics**, even though its game-scoring format differs from standard ATP BO5. The market-catalogue fixture resolver now explicitly recognizes the Next Gen ATP Finals tournament name as BO5, with a regression test. This does not imply ordinary ATP events or all Challenger events are BO5; explicit match format and known tournament exceptions remain the source of truth.


## 15. Superbet winner ordering and Betfan handicap payload audit — 2026-12-17

Read-only queries against isolated staging branch `user-api-staging-isolated-2026-12-16` (`br-green-river-bhcbm40k`). This is persisted-snapshot evidence only; it is not a complete provider catalogue and approves no aliases or settlement rules.

### Superbet

Persisted inventory in this snapshot:
- `521` — `Zwycięzca`: 382 markets / 764 outcomes.
- `1002` — `Liczba gemów`: 1,552 markets / 3,104 outcomes.
- `2392` — `Liczba setów`: 374 markets / 748 outcomes.

For winner market `521`, raw outcome metadata identifies code `1` / outcome ID `1329` and code `2` / outcome ID `1330`. The provider event payload has `event_name` in `participant 1·participant 2` order. Code 1 matched the first event-name participant in 382/382 outcomes; code 2 matched the second in 381/382. The single exception is a participant alias case: provider event name says `Guillermo Tunas`, while the persisted outcome and canonical event participant say `Guillermo Delgadillo`. The outcome resolves to canonical participant B in this event. Therefore, never map Superbet code 1/2 directly to canonical `player_a`/`player_b`; resolve participant identity through provider-event participant mapping first. Sampled winner payloads contain the tag `void_service`; its settlement meaning is not established by this observation.

For market `1002` (match total games), raw outcome ID `4263` / metadata code `+` is labelled Powyżej and ID `4262` / code `-` is Poniżej. For market `2392` (match total sets), raw outcome ID `6017` / code `+` is Powyżej and ID `6016` / code `-` is Poniżej. The line appears in `specifiers.line`, nested `specifiers.total`, and `special_bet_value`. This confirms source labels and payload structure only, not cross-provider settlement equivalence.

### Betfan

Persisted inventory:
- `-2560` — handicap gemowy: 750 markets / 1,500 outcomes.
- `-2572` — handicap setowy: 536 markets / 1,072 outcomes.

Every market in both groups has exactly two outcomes. Each outcome label ends with its own signed handicap. A parser that extracts the final parenthesized numeric token (rather than the first parenthesized token) successfully parses both outcomes in all 750/750 game-handicap markets and 536/536 set-handicap markets. This matters because participant names can themselves contain parentheses, e.g. `Kenta (2004) Miyoshi (+1.5)`. In all 1,286 markets, the two outcome-level signed lines are exact opposites.

The market-level `specifiers.line` matches one of the two outcome-level signed lines in all 750/750 game-handicap markets and 536/536 set-handicap markets. It does not identify which participant receives that line: for `-2560`, it matched the negative outcome in 417 markets and the positive outcome in 333; for `-2572`, it matched each side in 268 markets. Keep market-level line separate from each outcome's subject participant and signed line.

### Implementation consequence

Added regression tests to `workers/shared/market-catalogue.test.ts` for player names containing a parenthesized birth year followed by a signed handicap. The parser still extracts only the explicit participant string and signed line; it does not resolve player IDs, perform fuzzy alias matching, or approve a market. The tests are in the draft PR and await CI.

No aliases, market IDs, selection IDs, participant aliases, or settlement rules are approved by this evidence. No staging/production deployment, migration, backfill, or data mutation was performed.


## 16. Betfan handicap participant identity coverage — 2026-12-17

A read-only audit extracted the participant label by removing only the final signed handicap token (not earlier parentheses) from every persisted Betfan handicap outcome, then compared the result with confirmed Betfan aliases and canonical player display names.

- Game handicap `-2560`: 1,500 outcomes, 225 distinct participant labels.
- Set handicap `-2572`: 1,072 outcomes, 230 distinct participant labels.
- Every outcome label matched either a confirmed Betfan alias or an exact canonical player display name.
- Three labels initially appeared to have two player records: Markus Malaszszak, Pierre Delage and Yasutaka Uchiyama. In each case one record is a duplicate whose `merged_into_player_id` points to the other record. After resolving the merge root, all 225/225 game-handicap participant labels and 230/230 set-handicap labels resolve to exactly one canonical player.
- No unresolved or genuinely ambiguous participant labels remained in this snapshot after applying the existing player-merge relationship.

This is a coverage observation for the persisted staging sample, not approval of any market mapping. The ingestion path must still use explicit alias/provider identity and merge-root resolution; it must not select a player from fuzzy text similarity. No alias rows, player records, or source data were changed.


## 17. Migration constraint review — 2026-12-17

Static review found a PostgreSQL CHECK-constraint edge case in the canonical-market migration: a CHECK expression evaluating to NULL is accepted, so the former `period_type = 'set' AND period_number BETWEEN 1 AND 5` branch did not explicitly reject a NULL period number. Updated the constraint to require `period_number IS NOT NULL` for set periods, while retaining the 1–5 range and requiring NULL for non-set periods.

This is a draft migration-only correction in this PR. It has not been applied to staging or production. A database execution/rollback test is still required before migration approval.


## 18. Betclic set-handicap participant alias coverage — 2026-12-17

Read-only audit of persisted Betclic `sets_handicap` rows:
- 234 markets / 468 outcomes, with two outcomes and signed participant handicap labels per market.
- The final signed numeric token was removed from each outcome label to obtain the participant name.
- 345/468 outcome labels matched an existing confirmed Betclic alias or exact canonical player display name.
- The remaining 123 outcomes represented 44 distinct participant names without an exact alias/display-name match.
- An order-independent exact token-multiset comparison found candidate canonical player records for 40/44 names. Four names had no token-multiset candidate. None of the 44 had multiple distinct canonical merge roots among these candidates.

These 40 are review candidates only. Token-multiset equality does not prove identity, and no aliases were created or approved. The 4 names without candidates remain unresolved. Do not use fuzzy auto-matching or use these candidate counts as evidence that the source selections are mapped. This is separate from the previously reported 130 outcome-level participant matches unresolved against event participant identities; the comparison sets and matching methods differ.


## 19. Exact-count total sets — Betclic and Betfan staging evidence — 2026-12-17

Read-only persisted-snapshot audit:
- Betclic `total_sets_exact`: 235 markets / 470 outcomes. 224 markets carry requested source code `ca_ten_sts` (448 outcomes); 11 carry `default` (22 outcomes). All observed selections are exactly `2` and `3`. The two groups share the same displayed market type but differ in requested source-code metadata; keep the code/specifier signature in the provider alias identity and do not collapse solely by the label.
- Betfan `-2943` (`Dokładna liczba setów`): 255 markets / 524 outcomes. 241 markets have selections `2,3`; 14 have selections `3,4,5`. The latter 14 events are Next Gen ATP Finals fixtures in the persisted snapshot, with event result evidence showing matches completed in three or four short sets; this is consistent with the Next Gen best-of-five format. The three-selection source contract is not the same source shape as the two-selection BO3 contract, even though both represent exact set count.

The exact-count selection remains distinct from total-sets Over/Under. Derived result predicates are logical consequences only and must not be used to replace the source price or its settlement profile. For BO3, 2 sets implies Under 2.5 and 3 sets implies Over 2.5. For BO5, 3/4/5 sets imply the already documented threshold predicates. Preserve the exact-count source selection, match format, and provider settlement rules.

No canonical alias was approved, and no market/outcome rows were updated.


## 20. Canonical migration integrity hardening — 2026-12-17

Static review found two safeguards worth making explicit before any migration execution:
- The idempotency guards for foreign keys and CHECK constraints now scope `pg_constraint` lookups to the target table's `conrelid`, not only the constraint name. This avoids a same-named constraint on another relation incorrectly suppressing creation.
- Outcome rows mapped to `EXACT_SCORE` must now carry a non-empty `canonical_selection_value` on both the main provider outcomes table and the Betfan catalogue outcomes table. This enforces the model's rule that dynamic exact-score values live on the selection, rather than in a per-score alias or market name.

These are draft migration changes only. They have not been executed against staging or production. A PostgreSQL migration execution test and negative constraint tests are still required before approval.


## 21. Betclic set-handicap name review queue — candidate pairs (not approved) — 2026-12-17

The 40 exact token-multiset candidates identified in section 18 are listed below to make manual identity review reproducible. These are **not approved aliases**. Token equality ignores word order and therefore cannot establish identity by itself. A reviewer must verify the source event, participant, and canonical profile before adding any confirmed alias.

| Betclic outcome participant label | Exact-token candidate in canonical player profiles |
|---|---|
| Adrian Oetzbach | Oetzbach Adrian |
| Alan Magadan | Magadan Alan |
| Alvaro Guillen Meza | Guillen Meza Alvaro |
| Antoine Ghibaudo | Ghibaudo Antoine |
| Boris Arias | Arias Boris |
| Breno Braga | Braga Breno |
| Bruno Fernandez | Fernandez Bruno |
| Buvaysar Gadamauri | Gadamauri Buvaysar |
| Carlos Eduardo Lino | Lino Carlos Eduardo |
| Elmer Moeller | Moeller Elmer |
| Florent Bax | Bax Florent |
| Florian Broska | Broska Florian |
| Franco Agamenone | Agamenone Franco |
| Georgii Kravchenko | Kravchenko Georgii |
| Gonzalo Villanueva | Villanueva Gonzalo |
| Igor Ribeiro Marcondes | No exact-token candidate |
| Ivan Marrero Curbelo | Marrero Curbelo Ivan |
| Jie Cui | Cui Jie |
| Joao Goncalves | No exact-token candidate |
| Joao Vitor Goncalves Ceolin | Goncalves Ceolin Joao Vitor |
| Juan Sebastian Gomez | Gomez Juan Sebastian |
| Kasidit Samrej | Samrej Kasidit |
| Keshav Chopra | Chopra Keshav |
| Leonardo Rossi | Rossi Leonardo |
| Leonardo Storck Franca | Storck Franca Leonardo |
| Lorenzo Claverie | Claverie Lorenzo |
| Luciano Emanuel Ambrogi | Ambrogi Luciano Emanuel |
| Marat Sharipov | Sharipov Marat |
| Martin Borisiouk | Borisiouk Martin |
| Matthew Dellavedova | Dellavedova Matthew |
| Max Wiskandt | Wiskandt Max |
| Naoya Honda | Honda Naoya |
| Pedro Boscardin Dias | Boscardin Dias Pedro |
| Petr Brunclik | Brunclik Petr |
| Preston Brown | Brown Preston |
| Ryan Dickerson | Dickerson Ryan |
| Santiago Fa Rodriguez Taverna | No exact-token candidate |
| Thiago Cigarran | Cigarran Thiago |
| Tomás Martinez | No exact-token candidate |
| Tri Srisen | Srisen Tri |
| Vadym Ursu | Ursu Vadym |
| Victor Hugo Remondy Pagotto | Remondy Pagotto Victor Hugo |
| Wilson Leite | Leite Wilson |
| Yaroslav Demin | Demin Yaroslav |

The four unresolved labels remain: Igor Ribeiro Marcondes, Joao Goncalves, Santiago Fa Rodriguez Taverna, and Tomás Martinez. Do not invent aliases for them or use fuzzy matching to close the gap. This queue is evidence for manual review only; it does not alter player aliases or market mapping status.


## 22. Player total games — provider source scope evidence — 2026-12-17

Read-only audit of persisted staging markets found the same broad market family represented through three different provider contracts. It must remain distinct from match-level `TOTAL_GAMES`.

| Provider | Source market ID | Markets / outcomes | How the player subject is represented |
|---|---|---:|---|
| Betclic | `player_total_games` | 1,349 / 2,698 | Explicit `specifiers.player`; 248 distinct subject labels; `specifiers.line`; selections Poniżej/Powyżej |
| Betfan | `-2564`, `-2565` | 372 / 744; 386 / 772 | Player name embedded in `market_type_name` (e.g. `Tomas Martinez - liczba gemów`); line in specifiers; selections Poniżej/Powyżej |
| LVBet | `16165` | 307 / 614 | Market label identifies `player 1 total games` or `player 2 total games`; subject must be resolved from the ordered participants in the provider fixture, not from a fixed canonical A/B assumption |

Additional observations:
- Every sampled source market in these three families has the Over/Under pair (two outcomes).
- Betclic exposes 12 distinct line values in this snapshot; Betfan exposes 10 per player market ID; LVBet exposes 9.
- LVBet's ID `16165` contains 150 `player 1 total games` markets, 155 `player 2 total games` markets, and two single-set variants (one per player). Do not collapse the single-set variants into match-level totals.
- Betfan market title provides the explicit player subject even when the fixture participant strings use initials or surname-first order. The subject must still resolve to a canonical player through the player identity layer; do not infer identity from fixture position.
- Betclic's explicit `specifiers.player` is the authoritative source subject field. The event fixture labels often use surname-first order, so literal string comparison is insufficient for identity validation.
- LVBet participant order must be taken from its provider fixture representation. The shared result metadata can have a different player ordering and must not silently replace the provider's source order.

Canonicalization consequence:
- Introduce/use a distinct `PLAYER_TOTAL_GAMES` market family with an explicit canonical subject player, period scope (match vs set), line, and selection relation (OVER/UNDER).
- Match total games and player total games are never aliases.
- Player 1 / Player 2 are provider-relative labels. Resolve them to a player ID using the same provider fixture's participant ordering before aggregation.
- A player name embedded in a market title or `specifiers.player` is a source identity field, not proof that the identity alias is approved.
- Keep match-level and set-level player totals separate; a set-specific market must carry the set period.

No aliases were approved and no provider rows were modified.


## 23. Existing canonical-markets CHECK constraint hardening — 2026-12-17

The isolated staging schema already contains `canonical_markets_check`, whose set-period branch uses `period_number >= 1 AND period_number <= 5` without an explicit `period_number IS NOT NULL`. In PostgreSQL, a CHECK expression evaluating to NULL does not reject the row. Therefore a `period_type='set'` row with a NULL period number could pass that legacy constraint.

The migration now adds a separate, table-scoped, idempotency-guarded `canonical_markets_period_number_ck` constraint that explicitly requires `period_number IS NOT NULL` for set periods and requires NULL for non-set periods. This is additive and leaves the legacy constraint in place. It has not been executed; migration and negative tests remain pending.


## 24. Existing canonical dictionary staging inventory — 2026-12-17

Read-only counts from isolated staging:
- `provider_market_aliases`: 1,911 rows; all 1,911 are `pending`; zero approved.
  - Betclic 508, Betfan 1,388, eFortuna 2, LVBet 9, STS 1, Superbet 3.
- `provider_selection_aliases`: 0 rows.
- `canonical_markets`: 0 rows.
- `canonical_selections`: 6 rows, all approved (the stable generic selection identities).

This confirms that the current provider market inventory is only a pending review queue. There are no approved market mappings in this staging snapshot and no canonical market definitions yet. Do not treat the presence of 1,911 alias rows as evidence of normalization or cross-provider equivalence. The new research sections enrich evidence only; they do not approve any of those rows.


## 25. Exact score scope — match set-score vs individual-set game score — 2026-12-17

The persisted staging sample confirms that labels containing a score are not one interchangeable market family:

| Provider source | Source ID | Scope / selections observed |
|---|---|---|
| Betclic | `exact_set_score` | Match score in sets: 0-2, 1-2, 2-0, 2-1; 302 markets / 1,208 outcomes |
| Betfan | `42` | Match score in sets: four BO3 outcomes (0:2, 1:2, 2:0, 2:1) or six BO5 outcomes (0:3 through 3:2); 255 markets / 1,048 outcomes |
| Betclic | `set_correct_score` | Exact game score of a named set; 227 markets / 3,174 outcomes (226 first-set markets and one second-set market); 14 score selections per market |
| Betfan | `-2930` | Exact game score of the first set; 224 markets / 3,136 outcomes; 14 score selections per market |

For the individual-set score markets, the observed score list includes 6:0 through 6:4, 7:5, 6:7, 7:6 and reverse-side equivalents. This is a different contract from the match's final set score.

Canonicalization requirements:
- Keep `MATCH_SET_SCORE` distinct from `SET_GAME_SCORE`.
- For `SET_GAME_SCORE`, period type and number are mandatory (e.g. first set vs second set); do not infer period from a generic label when the source has no period.
- Match set-score outcome universe depends on best-of format; preserve BO3/BO5 and source settlement profile.
- Exact score belongs in `canonical_selection_value`; participant orientation must be normalized only after source fixture participants have been resolved. Do not equate score strings by text alone.

No aliases were approved and no source rows were modified.


## 26. eFortuna retirement winner market inventory boundary — 2026-12-17

The isolated staging snapshot currently contains exactly two eFortuna winner market IDs:
- `ufo:mtyp:0x-01`: 353 markets / 706 outcomes; source name explicitly says `krecz=zwrot`.
- `ufo:mtyp:0x-3t`: 289 markets / 578 outcomes; source name explicitly says refund if the player loses 1:2 in sets.

No third eFortuna market type or persisted market name indicating `krecz=brak zwrotu` is present in this staging inventory. Therefore its source ID and exact settlement wording remain unverified. Do not invent an ID, infer it from `0x-01`, or map it to either observed contract. This is a coverage limitation of the current persisted snapshot, not proof that the provider does not offer such a market elsewhere.


## 27. Betfan handicap line-to-outcome-position invariant — 2026-12-17

A more precise read-only check resolves the earlier ambiguity around `specifiers.line` for Betfan signed handicap markets. After numeric normalization (including an explicit leading plus sign), the market line matches the signed line of outcome position 0 in **every** persisted market in all three audited families:

| Betfan source ID | Scope | Markets | Position-0 line matches market line |
|---|---|---:|---:|
| `-2560` | Match game handicap | 750 | 750 / 750 |
| `-2572` | Match set handicap | 536 | 536 / 536 |
| `-2929` | First-set game handicap | 378 | 378 / 378 |

For Betclic `sets_handicap`, the market-level `specifiers.line` is an unsigned magnitude (1.5) and matches the absolute value of each signed outcome line in all 234 markets (234/234). The outcome labels themselves carry the participant-specific signed line; decimal comma and decimal point both occur.

Important implementation rule:
- Betfan `specifiers.line` is the signed line attached to source `outcomePosition=0`; it is not a canonical player-A/player-B line.
- Resolve outcome subject from its explicit participant label and the provider event's participant identity layer. Never infer canonical A/B from outcome position alone.
- Betclic `specifiers.line` is only the shared absolute magnitude; retain each outcome's own signed line and resolved subject.
- Keep source market ID and period scope: `-2929` is first-set game handicap, not match game handicap.
- A signed line is part of the selection contract, not merely a display attribute. Opposite signs on the two participant outcomes are distinct selections.

This evidence establishes payload consistency only; it does not prove settlement equivalence between providers. No aliases were approved and no source rows were modified.


## 28. Migration staging preflight and idempotency cleanup — 2026-12-17

Read-only preflight against isolated staging confirms:
- All four source tables targeted by the migration currently have zero non-NULL canonical references (20,062 tennis markets; 47,834 tennis outcomes; 1,433 Betfan catalogue markets; 2,866 Betfan catalogue outcomes). Adding the new foreign keys will not encounter existing dangling canonical references in this snapshot.
- The latest staging schema already has market-level canonical columns, but the outcome-level subject/line columns are not yet present; the migration is expected to add those columns.
- Existing canonical dictionary inventory remains empty for canonical markets and market aliases remain pending (see section 24).

Static migration cleanup:
- Removed the duplicate anonymous period CHECK from the `CREATE TABLE` body. The migration now creates the single named, table-scoped period constraint in its idempotent DO block. This avoids installing two equivalent constraints on a fresh database while still hardening a table created by the earlier draft.
- The full migration has not been executed. Neon currently exposes ten branches in the project and temporary migration preparation previously failed at the project branch limit. No existing branch was repurposed or deleted to make room.


## 29. Match game handicap signed-outcome pair integrity — 2026-12-17

Read-only staging checks for the match-level game handicap family:
- Betclic `games_handicap`: 621 markets / 1,242 outcomes.
- Betfan `-2560`: 750 markets / 1,500 outcomes.
- Every market in both samples has exactly two outcomes, each label parses to a signed numeric line, and the two lines are exact opposites after decimal-comma normalization: Betclic 621/621; Betfan 750/750.
- Betclic `specifiers.line` is the unsigned magnitude; each outcome label carries its signed participant line (as in the Betclic set-handicap family).
- Betfan `specifiers.line` is the signed line for `outcomePosition=0`, consistent across all 750 markets, as established for the set-handicap families in section 27.

The isolated staging sample also has one Betclic first-set and one second-set game-handicap market (two outcomes each). They must retain their set period and must not be collapsed into match-level `games_handicap`.

This confirms structural line-pair integrity, not player identity or settlement equivalence. No aliases were approved and no source rows were modified.
