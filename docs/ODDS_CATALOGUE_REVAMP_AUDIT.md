# Odds catalogue revamp — implementation audit

Status: implementation in progress on `feature/odds-catalogue-full-offer`. No production resources or database objects have been changed.

## Accepted discovery rule

Discover eligible prematch singles events available from each bookmaker's source catalogue only when their scheduled start is strictly after now and no later than now + 7 days (168 hours). Exclude events that have started or finished, doubles, ITF, exhibitions, and non-tennis competitions. Do not require a Match Winner market for an event to qualify. Enforce the same horizon again during detail fetch/sync revalidation.

Eligible competition scope: ATP, WTA, WTA 125, Challenger, including qualifying draws where the provider exposes them.

## Applied provider horizon

All six bookmakers use the same rolling event window: scheduled start strictly after the current time and no later than current time + 168 hours. Started/live/finished events remain excluded. The limit is enforced during discovery and again at the provider's detail/sync boundary wherever the provider exposes such a path.

| Provider | Enforcement |
|---|---|
| BETFAN | Listing and detailed event timestamps are checked against the exact 168-hour window. Missing timestamps are rejected from catalogue ingestion. |
| eFortuna | Recursively follows time filters advertised by tournament metadata (32-filter safety ceiling); exact 168-hour eligibility is applied to discovered fixtures and revalidated before sync. |
| LVBet | Upstream `date_to` is set to now + 168 hours; API rejects requested horizons outside 1–168 hours; each sync batch re-discovers with the same bound. |
| Superbet | Upstream `endDate` is set to now + 168 hours; normalizer and detail sync both enforce the exact horizon; tournament IDs remain chunked by 15. |
| STS | Active-prematch WebSocket index and detailed event revalidation use a 168-hour maximum; event eligibility does not depend on Match Winner being present. |
| Betclic | Paginated feed is filtered to 168 hours; sync re-discovers requested IDs within the same horizon. Pagination remains bounded at 50 pages and fails closed on a possibly partial catalogue. |

eFortuna's seven-day completeness depends on which future time-filter values the bookmaker advertises in tournament metadata. The local 168-hour guard is strict even if upstream returns a wider range; if metadata does not advertise filters reaching the whole week, discovery can be incomplete and must be monitored.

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
- Added opt-in PostgreSQL integration tests for LVBet and Superbet persistence/idempotency using a disposable test database URL; CI skips these 2 tests unless that URL is configured. A manual transaction on the non-production Neon branch `efortuna-batch-upsert-test` confirmed the public catalogue's seven-day SQL boundary: a synthetic event at +6 days was returned, an event at +8 days was excluded, and all test rows were rolled back (post-check found zero leftovers). Full automated public API SQL integration tests remain outstanding. Provider-normalization fixtures, BETFAN odds-history/snapshot tests, API response contract tests and frontend rendering fixtures are included.
- Backend validation passed on code commit `399e07ec6faf6296beac9397a0119e6abda31d23`: TypeScript, 15 test files / 103 tests passed, and public API, LVBet, Superbet and STS Worker validation/dry-run workflows succeeded. The 2 opt-in PostgreSQL integration tests were skipped in CI because no disposable test database URL was configured.
- Frontend PR checks passed on `8db93f9207938bb3c0459f44542a27e6ca7ef763`: frontend checks, dashboard asset validation, dashboard syntax checks, and 2 catalogue rendering tests.
- All PR validation jobs succeeded. Production deployment jobs were skipped.

## Pull requests and safety

- Backend draft PR: https://github.com/nocturneONS/predyktor/pull/95
- Frontend draft PR: https://github.com/nocturneONS/predyktor-www/pull/46
- Both PRs remain drafts. No PR was merged.
- Production deploy jobs are conditional and were skipped for these pull-request runs; validation/dry-run jobs only were executed.
- No production database migration, production write, secret update, or deployment was performed.

## Follow-up hardening — 2026-12-06

The initial implementation was reviewed again against the full requirements in the source plan. The following safeguards were added after that review:

- Provider-neutral diagnostics now count received, approved, rejected and unrecognized markets; outcomes received/approved/rejected; rejection reasons; each of the four approved market kinds; configured Total Games odds bounds; provider API/write errors; and event/batch counters. The orchestrator aggregates these values instead of dropping them when compacting provider responses.
- TOTAL_GAMES_MIN_ODDS and TOTAL_GAMES_MAX_ODDS are read from Worker environment bindings, default to 1.50 and 2.50, and are validated as finite decimal odds bounds. Both bounds are inclusive.
- Match Winner requires exactly two non-draw selections. Total Sets requires one Over and one Under; BO3 allows 2.5, while BO5 allows 2.5/3.5/4.5. Total Games requires one Over and one Under at the same provider-normalized line and checks both prices. Betclic splits line-bearing selections into independent line markets; Superbet and STS already normalize line identifiers separately; other provider formats are handled in their source adapters.
- Correct Score retains only tennis match-set outcomes possible in the configured format. BO3 is the default for standard tour matches; BO5 is used when the fixture/source explicitly provides it or when an ATP Grand Slam main draw is identified (qualifying remains BO3). Single-set exact-score markets are rejected. If a provider does not expose a match format, the default may omit BO5-only selections rather than guess.
- Provider market payload storage no longer duplicates the full source outcome array inside each market raw payload. Only selected outcomes are persisted. Provider outcome raw payloads are per-selection, not full market tables.
- Added approved_market_kind on market rows and approved_selection on outcome rows. On each sync, existing active markers for that provider event are cleared before the current allowlisted markets/selections are reactivated. This preserves historical rows but prevents stale disallowed markets/selections from appearing as current.
- The read-only /odds/catalogue API and legacy Match Winner /odds API now require the active approval markers. Eligible events remain in the catalogue even when they have zero approved markets. This is important: an empty bookmaker market list no longer removes the event.
- BETFAN odds-only persistence now stores only selected outcomes, not the original unfiltered outcome list. Its odds-only route remains separate from the legacy prediction-mapping route.
- LVBet, Superbet, STS and BETFAN explicitly reject ITF, futures, UTR, exhibition, legends, friendly and showmatch labels before accepting an otherwise eligible tour category.
- Betclic WTA 125 classification now requires a WTA 125 marker rather than any occurrence of the number 125.
- BOOST/Odds Boost is intentionally not implemented anywhere in this iteration, per the project owner's explicit scope change. No BOOST markets or promotional selections are detected, persisted or surfaced.

### Database migration status

- Added reversible migration migrations/20261206_approved_market_kind.sql for the two market approval markers, two selection approval markers and partial indexes.
- Applied the additive schema changes only to the non-production Neon branch br-little-boat-bhsp5p1m in project billowing-breeze-37306871. Schema inspection confirmed all four columns and indexes exist.
- Production Neon was not changed. No historical rows were deleted. No destructive operation was performed.
- On the non-production branch, both market tables currently have zero rows marked approved because no production ingest/backfill was run there. This is expected until the feature code is deployed to that test environment and a controlled fixture sync is run.

### Current verification status

- Backend PR #95 remains draft and unmerged. Frontend PR #46 remains draft and unmerged.
- Frontend CI for commit 8db93f9207938bb3c0459f44542a27e6ca7ef763 passed: frontend checks, dashboard asset validation, dashboard syntax checks, and catalogue renderer tests.
- Earlier backend CI passed before the follow-up hardening, but the latest backend changes have not yet completed a green CI run. A first CI run caught TypeScript issues, which were fixed; another run caught two additional typing issues, also fixed. A fresh complete run on the latest head is still required.
- The opt-in database integration tests are not configured in CI. The staging schema was inspected and the public API catalogue SQL was executed read-only against that branch; no eligible upcoming rows were present at the time of the query. A controlled end-to-end fixture insert/sync/read/rollback test is still outstanding.
- The source plan's BOOST tests are intentionally omitted, not outstanding work.

### Provider limits that must remain visible

- Betclic has resumable page windows and fails closed at its configured page ceiling rather than silently accepting a partial source list. A source catalogue beyond the configured ceiling requires a later continuation run.
- eFortuna recursively follows time filters advertised by tournament metadata, capped at 32 unique filters. Full seven-day coverage depends on the source actually advertising enough filters.
- LVBet exposes a full matches response through the current endpoint and the Worker batches market fetches; no explicit page cursor has been established from the inspected response contract. Its upstream completeness must be confirmed from real source responses.
- Superbet batches tournament IDs and event detail syncs, but the inspected catalogue response does not expose a documented page cursor. Source completeness should be confirmed against its returned category/tournament counts.
- STS consumes its active-prematch index and chunks detail fetches; no page cursor was found in the inspected index shape. The source index itself is the current discovery boundary.
- BETFAN requests each supported category's events endpoint and batches details/persistence. The inspected endpoint shape did not expose a pagination cursor. If the source caps a category response, this must be detected from source metadata/counts or a subsequent provider-specific continuation design.
- Betclic competition category currently depends on competitionName, because the inspected protobuf response does not expose a separate explicit tour-category field. This is a documented source limitation; do not broaden the match scope on ambiguous names.

### Verification update after follow-up fixes

- Backend branch head is now 4d5922108edc4a48749ec764e5a15e9e2f7cddaa. No completed GitHub Actions run is attached to this latest head.
- The most recent backend CI run executed on commit 6c6d8f9e0ad308c102024c985158ece9a5be22c0. TypeScript validation passed. Unit tests reported 118 passed, 1 failed, and 2 skipped; the single failure was an expected diagnostic outcome-count mismatch (the fixture contained 8 outcomes, not 7). The expectation was corrected in the later branch head.
- Later changes after that run include the no-approved-market LEFT JOIN correction, source tournament exclusions, BO5 inference for ATP Grand Slam main draws, and additional DB integration assertions. These later changes still require a fresh CI run.
- GitHub deployment workflow validation jobs failed because the shared unit-test step failed; every actual production deploy job was skipped. No production deployment occurred.
- Frontend PR #46 remains at head 8db93f9207938bb3c0459f44542a27e6ca7ef763 and all three frontend workflows passed.

- Additional final hardening after the last CI run: Total Sets 3.5/4.5 are now BO5-only; BO5 can be read from explicit source fields or inferred for ATP Grand Slam main draws; WTA 125-X naming variants are recognized; and STS/Superbet/BETFAN now exclude futures/UTR/exhibition/legends/friendly/showmatch tournaments. These additions are included in current branch head 4d5922108edc4a48749ec764e5a15e9e2f7cddaa and remain unverified by a fresh CI run.
