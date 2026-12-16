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

The result can be evaluated against any O/U threshold when the match format is known. However, an exact-count outcome is equivalent to an O/U outcome only when the set of possible match lengths makes the two settlement sets identical.

Examples:
- BO3: exactly 2 sets is equivalent to Under 2.5; exactly 3 sets is equivalent to Over 2.5.
- BO5: exactly 3 sets is equivalent to Under 3.5 (the minimum possible completed match length is 3 sets).
- BO5: exactly 4 sets is **not** identical to Over 3.5, because Over 3.5 also wins on a five-set match. It is also not identical to Under 4.5, because Under 4.5 also wins on a three-set match. Under 5.5 wins on every completed BO5 match and therefore is not equivalent to exactly 4 sets.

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
| LVBet | not resolved | Existing approved class `correct_score`; raw source type ID still requires focused extraction |

Set-specific correct-score source types remain excluded.

## 4. Public provider documentation / live-offer checks

- **STS official tennis help** documents match winner, exact number of sets, exact match score, and match set handicap. It defines set handicap as a whole-match set handicap. Source: https://pomoc.sts.pl/tenis/
- **eFortuna current tennis help** (updated 02/12/2026) documents exact match score for BO3 and BO5, match game handicap, match total games, and exact number of sets. Source: https://pomoc.efortuna.pl/article/18080
- **eFortuna live match offer** observed on 01/12/2026 includes match set handicap, exact match score, exact number of sets, and a distinct winner contract marked retirement-refund. The `ufo:mtyp:0x-3t` winner variant is excluded per product scope and must not be mapped. Source: https://www.efortuna.pl/zaklady-bukmacherskie/tenis/atp-challenger/m-atp-chall-soma-bay-singiel/makk-p-sciahbasi-m
- **Superbet public tennis market guide** documents match winner, set handicap, total games/sets Over-Under, and exact set score. Source: https://superbet.pl/wiki/jak-typowac-tenisa-ziemnego
- **LVBet public tennis guide** documents match/set/game handicaps, Over/Under and exact match score. Source: https://lvbet.pl/blog/jak-obstawiac-najwazniejsze-turnieje-tenisowe/

The public pages confirm product-level availability, but they do not disclose the source market type IDs used by the provider APIs. Those IDs still need to be extracted from live adapter payloads or current provider catalogues.

## 5. Remaining provider-code gaps

1. **eFortuna**: source code for the supported match set handicap and exact-number-of-sets market is not yet resolved. Do not infer it from labels or from the excluded `0x-3t` code.
2. **STS**: official help confirms the market families, but the current staging snapshot only exposes one source type ID in the shared market table; source codes for set handicap and exact-set count are not present in the current stored sample.
3. **Superbet**: public help confirms set handicap, but the source type ID / market UUID mapping is not resolved in the current staging sample.
4. **LVBet**: exact score class is known, but its exact source type ID and the set-handicap source class need focused raw payload extraction.
5. **Betclic**: the exact-count market and match set handicap are now identified in staging; adapter-level payload contract tests still need to prove which outcome field carries the participant identity and signed handicap.
6. **Betfan**: `-2572` and `174` are identified in the shared table; separate BETFAN catalogue ingestion needs the same source-code and outcome-contract verification.

No absence in the current staging snapshot should be interpreted as proof that a provider does not offer a market. The shared table currently reflects the ingest/filter coverage, not necessarily every live provider market.

## 6. Next research / implementation sequence

1. Extract focused raw market/outcome payload examples for the five in-scope families from each provider adapter.
2. Resolve source IDs for eFortuna, STS, Superbet and LVBet without guessing.
3. Verify participant-side orientation and signed-line parsing for set handicap.
4. Verify exact-count set outcome parsing and the BO3/BO5 outcome-compatibility function.
5. Keep all aliases pending until the user reviews semantic proposals; do not seed canonical definitions or backfill odds yet.
6. Add adapter tests for all five families, including negative tests for game handicap, first-set handicap, first-set totals, player props and excluded eFortuna `0x-3t`.
