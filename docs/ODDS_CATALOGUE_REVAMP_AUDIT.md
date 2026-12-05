# Odds catalogue revamp — implementation audit

Status: implementation in progress on `feature/odds-catalogue-full-offer`. No production resources or database objects have been changed.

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

Market classification must be provider-aware and retain original source IDs/names/specifiers. Unknown or ambiguous markets must be rejected from the public allowlist rather than guessed. Total Games threshold defaults to 1.50–2.50 inclusive on both sides; keep both bounds configurable. Example: line 22.5 with Under 1.65 and Over 2.25 qualifies. A line with either side below 1.50 or above 2.50, or with a missing side, is rejected. Evaluate each line independently; do not constrain the numeric game line itself (e.g. 12.5, 22.5, 35.5).

## Out of scope

BOOST is explicitly excluded from this iteration and can be considered separately later. No changes to prediction/ML calculations, settlement, strategy ledger, MTO alerts, prediction exports, or dashboard prediction data. No production deployment, production database migration, destructive operation, or writes against production as part of this branch work.

## Verification required before merge

- Unit tests for each provider's eligibility and market classification.
- Pagination tests covering more than 10 Betclic pages and partial/empty pages.
- Tests proving that future events beyond the old horizon are retained, while live/started/finished events and doubles/ITF are rejected.
- Idempotency tests proving repeated sync does not duplicate provider events, markets, outcomes, or odds history when prices are unchanged.
- Public API contract tests for all supported bookmakers and approved market types.
- Frontend tests/fixtures proving that missing markets from one bookmaker do not hide the event or other bookmakers' prices.
- CI green on both repositories before any deployment.

## Implementation status — current branch

Implemented on this feature branch:

- Added `workers/shared/market-catalogue.ts` as a fail-closed shared allowlist. It recognizes Match Winner aliases, Total Sets at 2.5/3.5/4.5, Correct Score, and Total Games.
- Applied the allowlist before persistence in BETFAN, eFortuna, LVBet, Betclic, Superbet and STS. BETFAN's separate catalogue now stores only approved markets.
- Total Games checks both Over and Under independently for each normalized source market. Both prices must be numeric and within inclusive 1.50–2.50; missing or duplicate sides reject that line. Source line/specifiers and provider IDs are retained.
- STS fixture eligibility no longer depends on market type 259 being present, and started fixtures are excluded strictly (not accepted for a 30-minute grace period). Superbet and eFortuna also reject fixtures whose scheduled start has passed.
- BETFAN no longer limits discovery to Warsaw today/tomorrow. Its event snapshot omits the unfiltered `games` payload, and its odds history now records only initial prices or actual price changes.
- eFortuna follows additional time filters explicitly advertised in each tournament's `filters` metadata, with a 32-filter safety ceiling.
- LVBet and Superbet discovery currently use a 8760-hour (365-day) source-query horizon; their APIs require explicit date bounds and still need a verified continuation/window strategy for offers beyond that horizon. Betclic now follows the complete future match feed without a fixed date horizon, and its sync revalidates IDs against that same full feed. STS uses the complete active-prematch WebSocket index without a fixed future horizon. Betclic pagination remains bounded at 50 pages and fails closed rather than returning a known partial result when the provider's reported total exceeds the fetched count.
- Added read-only `GET /odds/catalogue`, including a BETFAN catalogue-table union, returning provider-neutral approved markets for canonical upcoming events.
- Frontend now loads that catalogue and renders the available markets from each bookmaker in expanded match details while retaining the existing winner-odds feed.

### Remaining verification / known limits

- LVBet and Superbet still have a 365-day discovery bound because their upstream APIs require explicit date bounds. Do not claim these two sources are unlimited until their maximum supported date range is verified or a safe date-window continuation workflow is implemented.
- Betclic's 50-page ceiling is deliberate protection against an unbounded Worker run. If the source reports more than 1000 records, discovery fails closed and needs a continuation/batched pagination design rather than silently syncing a partial list.
- eFortuna future coverage depends on the time-filter values actually advertised in tournament metadata, with a 32-filter safety ceiling. Discovery recursively follows those advertised filters; if the provider advertises only today/tomorrow, the source does not currently expose a broader filter through this path.
- Add/complete provider raw-payload contract fixtures, idempotency coverage, public API SQL contract tests against a non-production test database, and a frontend fixture proving a provider missing one market does not hide the event or other providers.
- Backend validation passed on the latest code commit `5f32aee8ed879b846edb86fc7449f65d0e5584ba`: TypeScript, all 14 test files / 89 tests, and the public API, LVBet, Superbet and STS Worker validation/dry-run workflows succeeded. A later commit changed this audit document only.
- Frontend PR checks passed: frontend checks, dashboard asset validation, and dashboard syntax checks.
- Added public API response contract tests for mixed bookmakers, unsupported competitions, unsupported markets, and Total Games two-sided price filtering. Remaining tests are provider raw-payload contract fixtures, idempotency coverage, SQL integration tests against a non-production test database, and a frontend mixed-provider fixture.

## Pull requests and safety

- Backend draft PR: https://github.com/nocturneONS/predyktor/pull/95
- Frontend draft PR: https://github.com/nocturneONS/predyktor-www/pull/46
- Both PRs remain drafts. No PR was merged.
- Production deploy jobs are conditional and were skipped for these pull-request runs; validation/dry-run jobs only were executed.
- No production database migration, production write, secret update, or deployment was performed.
