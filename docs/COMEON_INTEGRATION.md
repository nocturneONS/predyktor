# ComeOn provider discovery and ingestion

## Confirmed upstream protocol (HAR captured 2026-12-04)

- REST host: https://www.comeon.pl/sportsbook-api/api
- Franchise: POLAND_COMEON; locale: pl; tennis sport ID: 6.
- WebSocket: wss://www.comeon.pl/sportsbook-api/ws?franchiseCode=POLAND_COMEON&locale=pl
- Binary HAR frames are base64 serialization of UTF-8 JSON.
- Client waits for SETUP, then sends SUBSCRIBE on route events.
- INITIAL_STATE contains events, markets, selections, selectionPacks and marketTypes.
- Decimal odds are in selections[].trueOdds; status is selections[].status.
- Market metadata includes marketType.id, marketType.name and marketType.marketGroupIds.

Example subscription:
{"type":"SUBSCRIBE","streamId":1,"route":"events","version":1,"payload":{"filters":{"eventIds":[4607541],"marketGroupIds":[1,3,5,17],"includeEntities":["MARKET","SELECTION"]}}}

## Worker endpoints

- GET /health — local health; does not call ComeOn.
- GET /catalogue — REST leagues and dates with events. Optional from_date, to_date, horizon_days (1–31), page_size (1–1000).
- GET /probe?event_id=<id>&market_group_ids=1,3,5,17 — one bounded WebSocket subscription.
- GET /probe-markets — alias for /probe.

## Reliability guardrails

- Initial deployment is read-only. No Neon writes, cron or polling are enabled.
- One WebSocket connection and one subscription per probe invocation; timeout 12 seconds.
- Market group IDs are deduplicated and capped at 12.
- Catalogue page size capped at 1000 and horizon at 31 days.
- Do not fetch the full catalogue and all markets in one invocation. Separate discovery and bounded market batches.
- Respect Retry-After on HTTP 429; do not blindly retry permanent 4xx responses.
- Before enabling writes, define idempotent provider event/market/selection keys and a migration with bounded persistence and provider-isolated scheduling.

## HAR sample (historical, not live prices)

Event 4607541: Mena, Facundo – Turcanu, Radu David, league 21787, scheduled 2026-12-04T16:00:00Z. Winner market type 175 had odds 1.38 and 2.65. Total games market type 178 had line 21.5 and odds 1.69 / 1.93.
