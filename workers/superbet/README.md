# Superbet tennis prematch Worker

This provider reads the public Superbet Poland offer API and stores prematch tennis fixtures, markets, outcomes and changed decimal odds in the canonical tennis_* provider registry.

## Scope

- Tennis only (sport_id=2).
- ATP, WTA, WTA 125 and Challenger categories only.
- Qualifying competitions are included when Superbet publishes them in those categories.
- ITF, UTR, exhibition categories and doubles fixtures are excluded.
- Prematch only. No live feed, SSE or WebSocket.
- The central odds orchestrator is the only scheduler.

## Upstream API confirmed from the supplied HAR

- GET /v2/pl-PL/sport/2/tournaments — active tournament catalog grouped by category.
- GET /v3/pl-PL/events?startDate=...&endDate=...&index=active-prematch&sports=2&tournaments=... — prematch event discovery.
- GET /v3/pl-PL/events?events=<event_id>&includeOnly=fixture,markets — full event market details.

The event-list response observed in the HAR contained one market per event, while the event-detail response contained the full market set. Therefore discovery and detail fetching are separate stages.

The captured requests had no cookies or Authorization header. An x-client-id header was present on event requests; the Worker supports an optional SUPERBET_CLIENT_ID secret but does not hardcode the captured browser value. The HAR does not establish rate-limit thresholds; the Worker starts with sequential requests, a 350 ms minimum interval, four bounded attempts and exponential backoff with jitter.

## Data handling

- Category filtering uses the category label returned by Superbet's tournament catalog (ATP, WTA, Challenger), not tournament-name substring matching.
- Qualification tournaments remain eligible if they belong to one of the selected categories.
- Singles are identified by exactly two names separated by the observed middle-dot delimiter; doubles/team names containing slash or comma are rejected.
- Market uniqueness includes both Superbet market type ID and market-line UUID, because one market type can occur multiple times for different sets/lines.
- Outcome IDs use Superbet's odds UUID.
- Odds are saved as decimal values only when the selection is active and displayable. Suspended/hidden outcomes are retained with a null current price.
- Odds history is appended only when the decimal price changes, matching existing LVBet ingestion behavior.

## Runtime endpoints

- GET /health — configuration and NeonDB connectivity.
- GET /discover?horizon_hours=48 — eligible future prematch singles event references.
- GET /preview?horizon_hours=48&limit=2 — read-only market preview (available only outside write mode).
- POST /sync — authenticated sync of 1–3 event references.

The sync endpoint requires Authorization: Bearer <SYNC_TOKEN>. Set the Worker secret SYNC_TOKEN and the orchestrator secret SUPERBET_SYNC_TOKEN to the same value. If Superbet requires the captured client header in production, set SUPERBET_CLIENT_ID as a Worker secret.

## Deployment

Use wrangler.superbet.production.toml. Deploy only after type checks, normalization tests, read-only preview and a bounded write test. Production deployment is intentionally separate from this code change.
