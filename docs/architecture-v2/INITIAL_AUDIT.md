# PREDYKTOR 2.0 — Initial Architecture Audit

Audit date: 2026-12-15
Scope: read-only inspection of GitHub main branches and Neon production metadata/statistics.
No production data or application code was modified by this audit.

## Executive summary

The current system is a functioning odds-ingestion and prediction platform, but the public frontend still exposes a broader tennis-event experience than the agreed product requires. The most important architectural boundary to preserve is:

1. bookmaker odds ingestion and market monitoring;
2. independent prediction generation and settlement for both model generations;
3. product publication of selected betting tips;
4. settlement of published tips;
5. user entitlements and per-tip reactions.

These are separate responsibilities and should not be collapsed into one dataset or workflow.

## Repositories and branch observations

- Backend/private engine: `nocturneONS/predyktor`.
- Frontend/public site: `nocturneONS/predyktor-www`.
- Backend branch `architecture-v2` exists and currently contains the product-scope baseline commit.
- Frontend branch `architecture-v2` exists, but inspection showed its latest commit was created by `github-actions[bot]` with message `Update PREDYKTOR dashboard data`. The public data publishing workflow clones and pushes to the frontend repository's main branch. Treat the frontend architecture branch as potentially contaminated by automated data publishing; verify ancestry and recreate/refresh it deliberately before frontend implementation.

## Neon production inventory

The inspected PREDYKTOR Neon production branch reports 48 user tables across `public` and `app_private`; approximate total logical relation size is 102.5 MB. Sizes below are from `pg_total_relation_size`, including indexes, and row counts are PostgreSQL estimates.

Largest relations:
| Table | Estimated rows | Total size |
|---|---:|---:|
| public.tennis_event_outcomes | 43,734 | 22 MB |
| public.tennis_event_odds_history | 78,736 | 13 MB |
| public.tennis_event_markets | 18,368 | 10 MB |
| public.tennis_event_odds_first_update | 41,992 | 4.0 MB |
| public.tennis_event_provider_ids | 2,020 | 2.4 MB |
| public.tennis_player_aliases | 5,676 | 2.1 MB |
| public.tennis_players | 3,271 | 1.9 MB |
| public.tennis_player_provider_ids | 4,113 | 1.8 MB |
| public.predictions | 256 | 1.4 MB |
| public.settlement_checks | 4,844 | 1.1 MB |
| public.ml_v2_predictions | 210 | 488 KB |
| public.ml_v2_prediction_settlements | 46 | 48 KB |
| public.zeus_strategy_picks | 120 | 128 KB |
| public.zeus_strategy_decisions | 69 | 88 KB |

User-related tables observed with zero estimated rows include:
- app_private.user_favorites
- app_private.user_coupons
- app_private.user_coupon_legs
- app_private.user_saved_predictions

Zero estimated rows does not alone prove a table or API is unused. Check exact counts, foreign keys, policies, functions, grants and external clients before dropping.

## Existing odds ingestion and retention

The documented architecture in `workers/odds-orchestrator/README.md` says:
- Cloudflare Cron Trigger is the only scheduled entry point for bookmaker odds collection.
- Orchestrator dispatches six provider Workflows: Betclic, BETFAN, eFortuna, LVBet, Superbet and STS.
- Provider workflows run independently with concurrency limit one.
- The odds stack is explicitly separate from prediction generation, settlement, strategy ledger and dashboard exports.
- BETFAN uses dedicated `betfan_catalog_*` tables.

The existing `.github/workflows/neon-event-retention.yml` runs daily at 03:17 UTC and deletes rows from `public.tennis_events` older than 72 hours using `created_at`. **This is not a 72-hour odds-history retention job.** It does not delete from `tennis_event_odds_history`. This distinction is critical: do not mistake the existing event cleanup for the requested raw odds TTL.

The public API exposes per-outcome odds history in its response shape. The frontend consumes bookmaker odds, movement and history in match detail components. Before adding a 72-hour TTL to `tennis_event_odds_history`, inspect every consumer and preserve:
- first/opening odds (including `tennis_event_odds_first_update`);
- publication-time odds and bookmaker/market/outcome identity;
- any required closing/reference odds for prediction and tip analytics;
- Dropping Odds qualification evidence/events if they must remain visible after raw ticks expire.

The documented main prediction pipeline selects a complete main match-winner market and uses immutable first odds for its prediction input. It stores source context in `predictions.source_payload`. ML v2 stores optional odds snapshots in `ml_v2_predictions`. These durable snapshots are important to preserve.

## Current prediction and settlement responsibilities

The documented `docs/PIPELINE.md` says the main production pipeline:
1. refreshes annual CSV archives;
2. builds features without retraining/overwriting the production model;
3. reads upcoming canonical events from Neon;
4. selects complete first-odds pairs;
5. generates and persists predictions;
6. performs MTO checks;
7. retrieves official results and settles existing predictions;
8. exports prediction, stats, settlement and match-intelligence JSON;
9. publishes those exports to `predyktor-www`.

The same document still contains Zeus strategy steps and exports, plus match-intelligence for all upcoming canonical events. Those conflict with the new product scope and require refactoring. However, **do not remove model prediction settlement**. The user explicitly requires independent evaluation of both models.

ML v2 is documented as experimental and isolated from ML v1. It has separate registry, immutable predictions and immutable settlements. Its monitoring workflow runs after the main pipeline and on a daily safety schedule, trains forward candidates and stores v1/v2 monitoring snapshots when schema is present. Preserve this independent comparison/evaluation path.

Important distinction:
- model predictions are generated and settled for evaluation, whether or not published;
- published tips are selected product items with their own publication snapshot and settlement;
- odds monitoring remains continuous and independent of whether a tip has been published.

## Current frontend/API findings

The public frontend `src/api.js` currently loads:
- public odds catalogue;
- live odds quotes;
- `predictions.json`;
- `stats.json`.

The inspected `src/app.js` contains client state and UI logic for favorites, coupon, user coupon history/stats, leaderboard-related state, ranking lookup, match result display, strategy suggestions and odds movement. It also has a segment filter for favorites and a match card favorite button. These are candidates for removal/refactor under the new product scope, but verify all references in HTML/CSS and User API before deleting.

The User API route allowlist currently includes:
`/me`, `/settings`, `/favorites`, `/saved-predictions`, `/coupons`, `/stats`, `/leaderboard`, and admin routes.
It contains a leaderboard handler and coupon-related calculations. Remove obsolete routes only after checking admin/auth/profile dependencies and confirming the new entitlement and reactions contract.

The frontend currently uses public odds snapshots and static JSON exports. A product-focused frontend should consume a published-tips read model rather than infer public tip publication directly from general fixture/prediction data.

## Zeus removal scope

Docs and workflow references show Zeus in:
- `docs/PIPELINE.md`;
- `docs/ZEUS_STRATEGY.md`;
- `docs/STRATEGY_LEDGER.md`;
- strategy processing/export in pipeline;
- `zeus_strategy_decisions` and `zeus_strategy_picks`;
- strategy tests/workflow;
- frontend strategy suggestion rendering and exported `strategies.json`.

The database also has Zeus tables with non-zero estimated rows. Do not drop them in the first cleanup migration until exact counts, FK dependencies, triggers, views, SQL functions, RLS/grants and any audit/backup requirements are checked. The product decision is to retire Zeus; it does not imply deletion of shared model predictions or odds data.

## Ranking scope

Rankings are deferred as a public product section, not necessarily removed from the backend. Main pipeline has an on-demand weekly ranking workflow. Rankings may still feed player identity/context or model features. Audit model/data dependencies before any ranking table or sync removal.

## Recommended target boundaries

1. **Odds ingestion & market monitoring:** provider adapters, canonical event identity, markets, current odds, first odds, raw ticks (72h max), compact signal records.
2. **Model prediction & evaluation:** both current model paths, immutable inputs/snapshots, independent result retrieval and settlement, model comparison.
3. **Published tips:** explicit published tip entity, market/selection, source model reference(s), publication state/time, immutable odds snapshot and access classification.
4. **Tip settlement & analytics:** only published tips; independent of model settlement; support multiple markets per match and correction/idempotency.
5. **User/account:** profile, roles, Free/Premium entitlements, Like/Unlike reaction per user and tip.
6. **Frontend read API:** product-only published tips, odds context and authorized Premium statistics; no general calendar/results feed.

## Risks and open verification tasks

- Verify the production branch/database identity and all schemas before destructive SQL.
- Inspect exact table DDL, FK graph, triggers, policies, views, routines and grants.
- Verify both model pipelines and whether v1/v2 are both active production paths or one is prospective monitoring.
- Verify actual TDI/TNS result retrieval callsites and current settlement matching logic.
- Verify odds-history API shape and every consumer before TTL implementation.
- Determine whether `tennis_event_outcomes` is current-state odds or result-bearing outcomes; do not infer from table name.
- Confirm actual exact row counts and timestamp distribution for odds history, especially future-event offers older than 72h.
- Check whether current `tennis_events` retention deletes events still referenced by predictions, settlements, odds or provider ID tables.
- Verify public repo branch publishing behavior and isolate architecture work from automated data commits.
- Define access policy for Strategic Value and AI analysis.
- Define exact tip settlement rules and retained closing/reference odds.
- Define Like/Unlike as an optional single reaction per user/tip (current working assumption).

## Safety and execution policy

This is an audit report only. No production table, row, workflow, Worker, API route, model or public frontend behavior was changed. Do not run TTL deletion, Zeus table drops, user-feature drops, or public deployment as part of this audit. First prepare reversible migrations and tests, then obtain explicit approval for production-impacting operations.
