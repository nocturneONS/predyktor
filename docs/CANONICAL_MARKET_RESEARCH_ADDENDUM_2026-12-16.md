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

## 2. Important distinction: exact number of sets vs Over/Under

Some bookmakers publish an exact-count market (outcomes such as `2`, `3`, `4`, `5`) instead of an Over/Under market. Preserve this as a source market variant with a canonical selection such as `EXACTLY_N_SETS` and numeric value N. Do not blindly rewrite the selection as Over or Under.

The exact-count selection must remain its own source contract. Separately, when a match result is known, calculate how that result settles every O/U line. This is a result-to-line settlement matrix, not a claim that the exact-count bet and one O/U bet have identical odds or winning-event sets.

| Match format | Actual sets played | O/U lines won by that result |
|---|---:|---|
| BO3 | 2 | Under 2.5 |
| BO3 | 3 | Over 2.5 |
| BO5 | 3 | Under 3.5, Under 4.5, Under 5.5 |
| BO5 | 4 | Over 3.5, Under 4.5, Under 5.5 |
| BO5 | 5 | Over 3.5, Over 4.5, Under 5.5 |

The number of possible sets depends on match format. A BO5 exact-count outcome of 4 sets is not interchangeable with Over 3.5 or Under 4.5: those O/U selections also win on other completed match lengths. Preserve exact-count and O/U contracts separately, while allowing the result-settlement engine to evaluate each O/U line from the actual completed set count.

Recommended data model:
- Keep `MATCH_TOTAL_SETS` as the family.
- Preserve the contract variant: `OVER_UNDER` (line + OVER/UNDER) versus `EXACT_COUNT` (EXACTLY_N).
- Store match format / maximum possible sets.
- Build a deterministic outcome-compatibility function for comparing settlement sets; only mark two selections as equivalent when their winning outcome sets are exactly equal. Similar or overlapping events must not be joined as if they were identical bets.

This distinction is essential before using exact-count offers in cross-bookmaker odds comparison, Value, or Dropping Odds.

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

## 5. Remaining provider-code gaps

1. **eFortuna**: `ufo:mtyp:0x-01` is confirmed for match winner with retirement-refund wording. The only other observed winner type, `ufo:mtyp:0x-3t`, is explicitly excluded by product scope. No supported set-handicap or exact-set-count type is present in the current shared staging snapshot. These missing codes must be obtained from adapter source/live payloads; do not infer them.
2. **STS**: `259` is confirmed for match winner. The current shared staging snapshot contains no other STS market type. Source codes for match set handicap, exact set count, total games, total sets and exact score are therefore not yet established from this DB snapshot, despite documented live-offer availability.
3. **Superbet**: `521` (winner), `1002` (total games) and `2392` (total sets) are confirmed. The current shared staging snapshot does not contain a match set-handicap or exact-score market type. Public offer documentation confirms those products exist, but their provider source codes are not resolved here.
4. **LVBet**: `4162` (winner), `4436` (total games), `5292` (total sets) and `10339` (exact match score / set betting) are confirmed. The current shared staging snapshot contains no match set-handicap type. The exact-score source type is now resolved.
5. **Betclic**: `sets_handicap`, `total_sets_exact`, `total_sets` and `exact_set_score` are confirmed. Adapter-level tests still need to prove participant identity and signed handicap parsing.
6. **Betfan**: `-2572` (set handicap), `174` (total sets), `42` (exact score), `47` (total games), and `6` (winner) are confirmed in the shared table. The separate BETFAN catalogue contains only a subset of those families in this snapshot; do not assume its current import path supports every shared-table market.

No absence in the current staging snapshot should be interpreted as proof that a provider does not offer a market. The shared table currently reflects the ingest/filter coverage, not necessarily every live provider market.

## 6. Next research / implementation sequence

1. Extract focused raw market/outcome payload examples for the five in-scope families from each provider adapter.
2. Resolve source IDs for eFortuna, STS, Superbet and LVBet without guessing.
3. Verify participant-side orientation and signed-line parsing for set handicap.
4. Verify exact-count set outcome parsing and the BO3/BO5 outcome-compatibility function.
5. Keep all aliases pending until the user reviews semantic proposals; do not seed canonical definitions or backfill odds yet.
6. Add adapter tests for all five families, including negative tests for game handicap, first-set handicap, first-set totals, player props and excluded eFortuna `0x-3t`.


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
