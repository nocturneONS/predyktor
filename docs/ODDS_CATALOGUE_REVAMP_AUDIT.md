# Odds catalogue revamp — implementation audit

Status: audit baseline for `feature/odds-catalogue-full-offer`. No production resources or database objects were changed.

## Accepted discovery rule

Discover every currently offered, eligible prematch singles event available from each bookmaker's source catalogue, regardless of how far in the future it starts. Exclude events that have started or finished, doubles, ITF, exhibitions, and non-tennis competitions. Do not require a Match Winner market for an event to qualify.

Eligible competition scope: ATP, WTA, WTA 125, Challenger, including qualifying draws where the provider exposes them.

## Confirmed backend constraints on main

| Component | Current restriction | Required direction |
|---|---|---|
| BETFAN | `discoverCatalog()` restricts event dates to Warsaw today/tomorrow; detail fetch repeats the date restriction. | Remove calendar-day filtering; retain singles and not-started checks. |
| eFortuna | Discovery calls separate `today,tomorrow` time filters; requires `hasMarkets === true`. | Determine supported all/future catalogue filter before changing upstream query. Event qualification must not depend on Match Winner specifically. |
| LVBet | Discovery sends `date_to`; normalizer rejects starts outside a supplied horizon; API validates 1–72 hours. | Establish provider's maximum/range semantics, then page or partition discovery without one oversized Worker invocation. Preserve bounded batches (currently max 20 fixtures, orchestrator batches 10). |
| Superbet | Catalogue is queried with start/end dates; normalizer applies a horizon capped at 72 hours. Tournament IDs are already chunked by 15. | Expand discovery to all currently offered prematch events using bounded date windows and existing tournament chunks. |
| STS | WebSocket index is normalized with a 48-hour default; detail fetch requires market type 259 (Match Winner) with exactly two outcomes. | Use the current index as the source of offered events; remove the winner-market qualification and retain singles/category/prematch validation. Keep detail batches at max 5. |
| Betclic | Discovery stops after 10 pages of 20; filtering is capped at 168 hours; sync re-discovers using 48 hours. | Paginate until source total/end-of-feed, use safe page/request limits and bounded sync batches (max 5). |
| Public API | `/odds` query set exposes winner prices only and several provider queries hard-limit events to the next 48 hours / 500 rows. | Expose the approved market catalogue, not only Match Winner, and return all upcoming offered events. Keep API read-only. |

## Storage and safety observations

- Canonical storage already exists: `tennis_events`, `tennis_event_provider_ids`, `tennis_event_markets`, `tennis_event_outcomes`, and `tennis_event_odds_history`.
- Provider event IDs and provider market/outcome IDs have uniqueness constraints; writes use UPSERT patterns. Preserve these identities and historical odds.
- BETFAN has a separate catalogue schema and currently persists every market, outcome, and raw payload. The revamp should apply the shared allowlist before persistence and avoid storing unrelated market payloads.
- Provider ingestion is orchestrated as separate Workflows. Keep provider isolation, bounded batches, retries, and per-provider diagnostics.
- The LVBet reliability note documents CPU/subrequest exhaustion when a whole catalogue was processed in one Worker invocation. Do not replace batching with a monolithic sync.
- The frontend reads the public `/odds` API and currently builds provider rows from each provider's winner-price object. Its expanded event detail already has a BETFAN-only extra-markets panel; it needs a provider-neutral market payload and display.

## Market policy to implement

Persist and expose only:
1. Match Winner.
2. Total Sets at supported lines 2.5, 3.5, and 4.5, where offered and applicable.
3. Correct Score.
4. Total Games: evaluate every offered line independently (there is no fixed line allowlist). Persist a line only when both Over and Under selections exist and each decimal price is within the configurable inclusive range 1.50–2.50. Preserve the exact source line (e.g. 22.5).

BOOST is metadata, not a market: expose it only when the bookmaker explicitly marks the event/offer as boosted. Never infer BOOST from price movement or value.

Market classification must be provider-aware and retain original source IDs/names/specifiers. Unknown or ambiguous markets must be rejected from the public allowlist rather than guessed. Total Games threshold defaults to 1.50–2.50 inclusive on both sides; keep both bounds configurable. Example: line 22.5 with Under 1.65 and Over 2.25 qualifies. A line with either side below 1.50 or above 2.50, or with a missing side, is rejected. Evaluate each line independently; do not constrain the numeric game line itself (e.g. 12.5, 22.5, 35.5).

## Out of scope

No changes to prediction/ML calculations, settlement, strategy ledger, MTO alerts, prediction exports, or dashboard prediction data. No production deployment, production database migration, destructive operation, or writes against production as part of this branch work.

## Verification required before merge

- Unit tests for each provider's eligibility and market classification.
- Pagination tests covering more than 10 Betclic pages and partial/empty pages.
- Tests proving that future events beyond the old horizon are retained, while live/started/finished events and doubles/ITF are rejected.
- Idempotency tests proving repeated sync does not duplicate provider events, markets, outcomes, or odds history when prices are unchanged.
- Public API contract tests for all supported bookmakers and approved market types.
- Frontend tests/fixtures proving that missing markets from one bookmaker do not hide the event or other bookmakers' prices.
- CI green on both repositories before any deployment.