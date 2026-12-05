# Odds catalogue revamp — implementation audit

Status: implementation in progress on `feature/odds-catalogue-full-offer`. No production resources or database objects have been changed.

## Accepted discovery rule

Discover eligible prematch singles events available from each bookmaker's source catalogue only when their scheduled start is strictly after now and no later than now + 7 days (168 hours). Exclude events that have started or finished, doubles, ITF, exhibitions, and non-tennis competitions. Do not require a Match Winner market for an event to qualify. Enforce the same horizon again during detail fetch/sync revalidation.

Eligible competition scope: ATP, WTA, WTA 125, Challenger, including qualifying draws where the provider exposes them.

## Confirmed backend constraints on main

| Component | Current restriction | Required direction |
|---|---|---|
| BETFAN | Apply an exact rolling 168-hour horizon to listing and detail fetch; reject missing timestamps, started/live events and events beyond seven days. | Remove calendar-day filtering; retain singles and not-started checks. |
| eFortuna | Follow time filters advertised by tournament metadata (with a 32-filter safety ceiling); apply exact rolling 168-hour eligibility to discovered fixtures and revalidate before sync. | Determine supported all/future catalogue filter before changing upstream query. Event qualification must not depend on Match Winner specifically. |
| LVBet | Set `date_to` to now + 168 hours; enforce a hard 1–168-hour API maximum and revalidate every batch against the same window. Preserve bounded batches. | Establish provider's maximum/range semantics, then page or partition discovery without one oversized Worker invocation. Preserve bounded batches (currently max 20 fixtures, orchestrator batches 10). |
| Superbet | Query a rolling now-to-now+168-hour window; normalizer and detail sync both enforce the seven-day maximum. Tournament IDs remain chunked by 15. Tournament IDs are already chunked by 15. | Expand discovery to all currently offered prematch events using bounded date windows and existing tournament chunks. |
| STS | WebSocket index and detail revalidation enforce a maximum 168-hour horizon; event eligibility remains independent of Match Winner presence. Keep detail batches at max 5. | Use the current index as the source of offered events; remove the winner-market qualification and retain singles/category/prematch validation. Keep detail batches at max 5. |
| Betclic | Discovery and sync revalidation both enforce a maximum 168-hour horizon. Pagination remains bounded at 50 pages and fails closed rather than returning a known partial result. | Paginate until source total/end-of-feed, use safe page/request limits and bounded sync batches (max 5). |
| Public API | `/odds` query set exposes winner prices only and several provider queries hard-limit events to the next 48 hours / 500 rows. | Expose the approved market catalogue, not only Match Winner, and constrain both catalogue and legacy odds responses to scheduled events within the next seven days. Keep API read-only. |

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
- Tests proving that events inside the seven-day window are retained, events beyond it are rejected, and live/started/finished events and doubles/ITF are rejected.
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
- All six providers now enforce a rolling 168-hour maximum. BETFAN applies it to both listed and detailed event timestamps; missing timestamps are rejected from catalogue ingestion. Its event snapshot omits the unfiltered `games` payload, and its odds history records only initial prices or actual price changes.
- eFortuna follows additional time filters explicitly advertised in each tournament's `filters` metadata, with a 32-filter safety ceiling.
- LVBet and Superbet query explicit provider date bounds ending at now + 168 hours. Betclic filters its paginated feed to the same rolling horizon and revalidates requested IDs during sync. STS filters its active-prematch WebSocket index and revalidates event details against the same seven-day limit. Betclic pagination remains bounded at 50 pages and fails closed rather than returning a known partial result when the provider's reported total exceeds the fetched count.
- Added read-only `GET /odds/catalogue`, including a BETFAN catalogue-table union, returning provider-neutral approved markets for canonical upcoming events.
- Frontend now loads that catalogue and renders the available markets from each bookmaker in expanded match details while retaining the existing winner-odds feed.

### Remaining verification / known limits

- All six providers now share the same strict 168-hour maximum. LVBet and Superbet use provider date bounds; their normalizers enforce the exact horizon after upstream responses are returned.
- Betclic's 50-page ceiling is deliberate protection against an unbounded Worker run. If the source reports more than 1000 records, discovery fails closed and needs a continuation/batched pagination design rather than silently syncing a partial list.
- eFortuna coverage within seven days depends on the future time-filter values advertised in tournament metadata, with a 32-filter safety ceiling. Discovery recursively follows those advertised filters, and the strict local horizon prevents ingesting anything beyond seven days. If metadata advertises no filters that reach the full seven days, upstream discovery may be incomplete and must be monitored.
- Added opt-in PostgreSQL integration tests for LVBet and Superbet persistence/idempotency using a disposable test database URL; these still need to be run by CI with a dedicated non-production Neon branch. Public API SQL integration tests against a non-production test database remain outstanding. Provider-normalization fixtures, BETFAN odds-history/snapshot tests, API response contract tests and frontend rendering fixtures are included.
- Backend validation passed on code commit `e42ab55448e390a09ea61a68f1af33d7d1cafaa2`: TypeScript, all 15 test files / 102 tests, and the public API, LVBet, Superbet and STS Worker validation/dry-run workflows succeeded. The latest audit-document commit does not change application code.
- Frontend PR checks passed on `8db93f9207938bb3c0459f44542a27e6ca7ef763`: frontend checks, dashboard asset validation, dashboard syntax checks, and 2 catalogue rendering tests.
- All PR validation jobs succeeded. Production deployment jobs were skipped.

## Pull requests and safety

- Backend draft PR: https://github.com/nocturneONS/predyktor/pull/95
- Frontend draft PR: https://github.com/nocturneONS/predyktor-www/pull/46
- Both PRs remain drafts. No PR was merged.
- Production deploy jobs are conditional and were skipped for these pull-request runs; validation/dry-run jobs only were executed.
- No production database migration, production write, secret update, or deployment was performed.
