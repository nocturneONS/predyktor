# iForBet tennis prematch Worker

This Worker ingests prematch tennis fixtures, markets, outcomes and changed decimal odds into the canonical PREDYKTOR tennis_* provider registry.

## Scope

- Tennis only.
- ATP, WTA, Challenger and WTA 125.
- Qualifying matches are included when they appear under one of those tour categories.
- Singles only. ITF, UTR, table tennis, doubles and outright/futures markets are excluded.
- Prematch only. Events whose scheduled start is at or before the current time are rejected. No livebetting API, SSE, WebSocket or live polling is used.
- The central PREDYKTOR odds orchestrator is the only scheduler.

## Upstream API confirmed in the supplied HAR

- GET /rest/market/categories — full category tree. The Worker dynamically locates the Tennis root and its ATP, WTA, Challenger and WTA 125 child categories.
- GET /rest/market/categories/multi/{categoryId}/events?gamesClass=major — event discovery for each selected category. The captured Challenger response included event IDs, start times, category/tournament IDs, participants and a partial market list.
- GET /rest/market/events/{eventId} — full event details. The captured response contained the complete eventGames market list and decimal prices.

The Worker uses event detail requests during bounded sync batches because the category listing can contain fewer eventGames than the event's gamesCount.

The HAR showed no Cookie or Authorization requirement for these market endpoints. The captured x-odds-session header values were placeholders rather than usable session credentials, so the Worker does not send that header. This must be rechecked against the first Cloudflare read-only discovery run.

## Rate and execution controls

- Sequential upstream requests.
- 350 ms minimum spacing between requests within an isolate.
- 20-second request timeout.
- Four bounded attempts for transient 408/425/429/5xx/network failures, exponential backoff with jitter and Retry-After support.
- Discovery is split into one category-tree request and one request per eligible tour category.
- Sync accepts at most five event references and fetches each full event detail sequentially.
- No provider rate-limit threshold was established by the HAR; 350 ms is a conservative initial pacing value, not a claim about iForBet's published limits.

## Data handling

- Provider event ID: eventId.
- Provider market ID: gameId (distinct from gameType, which is stored as market type).
- Provider outcome ID: outcomeId.
- Odds: outcomeOdds; only status 100 and decimal prices greater than 1 are stored as current prices. Other statuses are retained with a null current price.
- Odds history is appended only when a current decimal price changes, matching the existing Superbet provider Worker.
- Event/player matching and persistence use the shared tennis_players, tennis_events, tennis_event_provider_ids, tennis_event_markets, tennis_event_outcomes and tennis_event_odds_history tables.
- Database writes are transactional per event and protected by a provider-specific advisory lock.

## Runtime endpoints

- GET /health — configuration and NeonDB connectivity.
- GET /discover?horizon_hours=48 — future eligible prematch singles event references.
- GET /preview?horizon_hours=48&limit=2 — bounded market preview; disabled in write mode.
- POST /sync — authenticated sync of 1–5 event references.

The sync endpoint requires Authorization: Bearer SYNC_TOKEN. Set the Worker secret SYNC_TOKEN and orchestrator secret IFORBET_SYNC_TOKEN to the same value.

## Deployment

Use wrangler.iforbet.production.toml. Deployment is deliberately manual after validation. The orchestrator feature flag remains off until read-only discovery, DB health and a bounded write test are accepted.