# Published tips and product API — implementation blueprint

Date: 2026-12-15
Status: Approved target architecture; implementation must remain additive until verified.

## 1. Product contract

PREDYKTOR publishes betting tips, not a general tennis fixture/results portal.

The public product feed contains only explicitly published tips. It must not expose every upcoming canonical event, an independent calendar, or general yesterday/today/tomorrow match lists. Internal event, odds, results, rankings, and player data remain available to backend processes as required.

The existing pipeline currently exports predictions, strategy data, match intelligence for all upcoming canonical events, and static JSON to the frontend. This is a legacy delivery shape and must be replaced gradually by a published-tip read model. Do not remove internal data sources or provider ingestion as part of this frontend change.

## 2. Bounded contexts

### A. Canonical sports data (existing)
- Canonical events, players, provider identity mappings, markets, outcomes, odds, official results.
- Provider adapters and identity resolution remain independent of publication.
- No user-facing match feed is derived directly from this context.

### B. Model predictions (existing)
- Existing prediction generation and both current model paths remain untouched in this phase.
- Predictions are internal analytical records, not automatically published tips.
- Keep immutable prediction inputs and independent settlement/evaluation.

### C. Published tips (new product context)
A published tip is an explicit editorial/product decision and must not be inferred from the existence of a model prediction.

Recommended entity:
- `id` UUID primary key
- `event_id` UUID reference to canonical event
- `prediction_id` nullable reference to the source model prediction (where applicable)
- `tip_type` enum/text: `standard`, `value`, `strategic_value`, `dropping_odds`
- `market_key`, `selection_key`, `line_value` nullable
- `status`: `draft`, `published`, `settled`, `void`, `withdrawn`
- `published_at`, `created_at`, `updated_at`
- `access_tier`: `free` or `premium`
- immutable publication snapshot: provider, market/outcome identity, decimal odds, odds timestamp, and displayed selection/player identity
- optional analysis text and structured explanation metadata

A published tip is immutable in its essential selection and publication-time price. Corrections must be represented by an explicit audited correction/withdrawal event, not by silently rewriting the original snapshot.

Do not force a one-tip-per-match constraint: different markets/selections may exist for the same match. Prevent accidental duplicates with an idempotency key over event + market + selection + publication context, not event_id alone.

### D. Tip settlement and analytics (new product context)
- Settlement of published tips is separate from settlement of model predictions.
- One match may have multiple published tips, each settled according to its own market and selection.
- Support regular win/loss, retirement, walkover, cancelled, postponed, abandoned, and unresolved states. Rules must be market-aware; do not assume every non-regular result is a loss.
- Corrections from official sources must be auditable and idempotent.
- Historical tip statistics are calculated only from published tips and their settlements.
- Model evaluation continues to use all model predictions, independently of whether a tip was published.

### E. User access and reactions
- Entitlements are resolved server-side from authenticated user/account state.
- Free: 3 standard tips/day, 3 Value tips/day, up to 3 Dropping Odds items visible; no detailed tip statistics.
- Premium: all standard tips, all Value tips, full Dropping Odds, all tip statistics.
- Strategic Value and AI analysis entitlement remain configurable until explicitly decided; do not silently infer them from Premium rules.
- Like/Unlike only. One reaction per user per tip; toggling Like removes it. No favorites, saved tips, coupons, betslips, or user leaderboard in the target product.
- Anonymous/public access must never bypass Free limits by manipulating query parameters or pagination.

## 3. Read API

Introduce versioned product endpoints without breaking existing odds endpoints during migration:
- `GET /v1/tips` — published tips only; filters for type, status, date range and paging.
- `GET /v1/tips/:id` — authorized tip detail.
- `GET /v1/tips/:id/analytics` — Premium-gated detailed stats; free response may expose only explicitly approved non-statistical summary fields.
- `PUT /v1/tips/:id/reaction` — authenticated Like/Unlike, idempotent.
- `GET /v1/account/entitlements` — effective server-side access limits and plan.
- Admin-only publication, withdrawal, and correction routes must use existing authorization conventions and audit logging.

Do not expose raw prediction tables, all canonical events, provider secrets, or Neon connection data through the public API.

## 4. Frontend migration

The current frontend still contains:
- a general event catalogue and date navigation;
- Favorites;
- a coupon/betslip and coupon history;
- user stats and leaderboard;
- model/prediction and strategy-derived presentation;
- ranking and match-intelligence enrichment.

Target frontend:
- product dashboard with sections: Typy, Value typy, Value strategiczne, Dropping Odds;
- analytics nested inside Typy, not a separate top-level section;
- each card represents one published tip, not a generic match;
- card details: odds movement, Value indicator, H2H, statistics (Premium), AI analysis;
- no calendar/date navigation for unpublished matches;
- no favorites, coupon, saved tips, or leaderboard;
- Like/Unlike reaction only;
- keep the existing admin application and provider/identity review tools operational unless separately redesigned.

Migrate in parallel: add new API/data contract and new UI route/view, test against fixtures, then switch public entry point only after parity and entitlement tests pass. Do not remove the legacy UI until the new product view is verified.

## 5. Safe delivery sequence

1. Add published-tip schema and migration tests on a disposable/staging database.
2. Implement repository/service functions with transactions, idempotency and audit history.
3. Implement settlement mapping for published tips using the existing official-result ingestion outputs; do not alter model settlement.
4. Implement server-side entitlements and reactions with tests for anonymous, Free, Premium, admin, and boundary conditions.
5. Add versioned read API and contract tests.
6. Build frontend dashboard against mocked and staging API data.
7. Backfill/publish only explicitly approved existing picks; do not automatically publish every prediction or historical strategy row.
8. Compare old/new outputs, test access limits, verify Like/Unlike and settlement.
9. Switch public frontend after explicit release approval.
10. Remove legacy frontend/API routes and obsolete tables only after a dependency audit and confirmed migration.

## 6. Non-goals in this phase

- No changes to ML v1 or ML v2.
- No odds-history TTL changes.
- No destructive production schema/data operations.
- No deletion of canonical events, players, model predictions, model settlements, bookmaker ingestion, or historical source data.
- No removal of admin review tools merely because they are not public product features.

## 7. Acceptance criteria

- Public list contains published tips only.
- Same event can have multiple valid tips for different markets.
- Publication-time odds and selection identity are reproducible.
- Free limits are enforced server-side across pagination, filters, and direct detail requests.
- Premium analytics cannot be fetched by a Free account by calling the endpoint directly.
- Like/Unlike is idempotent and unique per user/tip.
- Tip settlement is independent of model settlement and handles void/correction states.
- Existing provider ingestion, canonical identity resolution, model generation and model settlement continue unchanged.

## Stan API 19.12.2026 (OwlTips)

Wdrożone na produkcji. Reakcje Like/Unlike z sekcji E zastąpiło głosowanie (migracja `migrations/20261219_tip_votes_and_ranking.sql`, wycofanie: `….rollback.sql`).

User API (`predyktor-user-api`):

| Metoda i ścieżka | Dostęp | Opis |
|---|---|---|
| `GET /tips?limit=&type=` | zalogowany | typy widoczne w planie; `market_odds` (kursy wszystkich bukmacherów, historia, Dropping alert), `votes_up`, `votes_down`, `my_vote`, `voting_open`, `trending`, `users_choice` |
| `PUT /tips/:id/vote` `{"vote":"up"\|"down"}` | zalogowany, typ widoczny w planie | oddaje lub zmienia głos; `409 voting_closed` od startu meczu |
| `DELETE /tips/:id/vote` | jw. | wycofuje głos (do startu meczu) |
| `POST`/`DELETE /tips/:id/reaction` | jw. | zgodność z wersją klasyczną: Like = kciuk w górę |
| `GET /community/ranking?period=30d\|all` | publiczny (z tokenem: `is_me`) | do 100 pozycji: `position`, `display_name`, `hits`, `votes`, `accuracy`; bez e-maili i identyfikatorów kont |
| `GET /history`, `GET /history/stats` | publiczny | historia typów (także przegrane); `votes_up`, `votes_down` |
| `GET /value` | zalogowany, limit planu | Value rynkowe; Value modelowe: `status: disabled` do walidacji |
| `GET /dropping-odds`, `GET /market-moves` | zalogowany, limit planu | Dropping Odds, Ruch rynku (wariant A) |
| `GET /news` | publiczny | opublikowane informacje prasowe |
| `GET/PATCH/DELETE /alerts/telegram`, `POST /alerts/telegram/link`, `POST /alerts/telegram/test` | admin + beta do startu płatnych planów | łączenie konta z @owltipsbot i wybór sygnałów |

Public API (`predyktor-public-api`): `/snapshot/value`, `/snapshot/market-moves` (Free: 3 pozycje).

Baza: blokadę głosu po starcie meczu wymusza trigger `published_tip_reactions_vote_window` (kaskady usunięcia konta lub typu nie są blokowane). Ranking liczy funkcja `app_private.tip_vote_ranking(days, limit)` (SECURITY DEFINER, tylko aktywne konta, tylko nazwy wyświetlane). Rola `predyktor_user_api` ma `INSERT (tip_id, auth_user_id, reaction)`, `UPDATE (reaction)`, `DELETE` i `EXECUTE` na funkcji rankingu.

