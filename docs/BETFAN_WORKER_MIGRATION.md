# BETFAN Cloudflare Worker — migration plan

## Current implementation

The Worker lives in `workers/betfan/index.ts` and is intentionally deployed only as a staging/dry-run service.

- Uses the public BETFAN web API; no provider API key is required by the existing Python integration.
- Discovers the four existing categories: ATP (396), WTA (399), WTA-125 (1238), Challenger (210).
- Extracts event records recursively from the API envelope and deduplicates by `eventId`.
- Excludes doubles and events that have started or are explicitly marked live.
- Restricts the daily catalogue to today and tomorrow in `Europe/Warsaw`.
- Fetches event details sequentially with a minimum 250 ms spacing, logs stage/status/latency/Cloudflare ray, and stops immediately on HTTP 403/429.
- Persists the complete event/game/outcome catalogue and current/history odds into the existing `betfan_catalog_*` tables.
- Includes an initial `predictions.ts` mapping/persistence path for pending, currently unmapped predictions: canonical/confirmed aliases, participant-order-independent player-ID matching, a 48-hour kickoff window, active strategy market selection, and writes to `betfan_events`, `betfan_market_outcomes`, `betfan_odds_current`, `betfan_odds_history` and `predictions.betfan_odds`.
- Serializes prediction mapping writes with the shared PostgreSQL advisory lock `(20261203, 1)`. Dry-run mapping reads prediction and alias data but does not write.
- Uses PostgreSQL advisory lock `(20261203, 1)`, shared with the eFortuna Worker, to serialize Cloudflare Worker writes to Neon.
- All operational HTTP endpoints require `Authorization: Bearer <INGEST_TOKEN>`. `/health` is read-only.

## Staging

Configuration: `wrangler.betfan.toml`

- Worker: `predyktor-betfan-ingest-staging`
- Mode: `dry-run`
- Writes: disabled
- Cron: not configured
- Region placement: Frankfurt (`aws:eu-central-1`)
- Hyperdrive: the existing PREDYKTOR Neon Hyperdrive binding

The staging deployment workflow is manual: `.github/workflows/deploy-betfan-staging.yml`.
It requires repository secrets `CLOUDFLARE_API_TOKEN` and `BETFAN_INGEST_TOKEN`.

## Not yet migrated

The Worker now has the first prediction-mapping persistence path, but it is not yet a parity replacement for `scripts/refresh_betfan.py`. Remaining gaps:

1. Refreshing existing mapped strategy outcome IDs via `game-outcomes-data`.
2. Full canonical player universe parity: the current Worker alias index uses prediction names and confirmed `betfan_player_aliases`; it does not yet ingest the complete historical CSV archive universe or write ambiguous candidates into `betfan_alias_review`.
3. Refreshing existing mapped predictions and outcome IDs on subsequent runs; current Worker mapping is initial/unmapped discovery only.
4. Running MTO alerts, Hades/Zeus/Hera strategy ledger and settlement coordination.
5. Publishing the dashboard JSON to `predyktor-www`.

Those jobs remain on the existing GitHub Actions/Python path until their Worker equivalents are implemented and reconciled.

## Production rollout gate

Do not deploy a production Worker, activate a Cloudflare cron, or disable the existing GitHub Actions workflow until:
- staging dry-run matches the current Python catalogue for the same provider snapshot;
- all four categories, event counts, markets, outcomes and current prices reconcile;
- strategy outcome refresh, player aliasing, ledger and website export have Worker equivalents;
- error handling, retries, 403/429 stop behavior and Neon lock behavior are validated.

Target schedule after the complete migration:
- BETFAN: every four hours at HH:50 UTC.
- eFortuna: every four hours at HH:52 UTC.

The existing GitHub Actions schedules remain the transition schedule in the meantime.
