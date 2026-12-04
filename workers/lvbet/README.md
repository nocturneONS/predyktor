# LVBet provider Worker

The LVBet integration reads the public LVBet offer API and writes tennis fixtures, markets, outcomes and changed decimal odds into the canonical `tennis_*` provider registry.

## Upstream API confirmed from HAR and terminal

- `GET /client-api/v5/matches/?is_live=false&date_to=...&sports_groups_ids=4&lang=pl`
- `GET /client-api/v5/sports-groups/?sports_groups_ids=...&lang=pl`
- `GET /client-api/v5/markets/search/?matches_ids=bc:...&lang=pl`

The match endpoint returns an array (or a `matches` envelope) with `match_id`, `date`, `home`, `away`, `sports_groups_ids` and `state`. Market search returns an array of market rows with `market_id`, `markets_class_id`, `name`, `label`, `line` and `selections[].selection_id/name/rate.decimal/status`.

No cookies or authorization headers are used for upstream reads.

## Runtime

- Worker: `predyktor-lvbet-ingest-prod`
- Database: existing NeonDB Hyperdrive binding `HYPERDRIVE`
- Provider key in PostgreSQL: `lvbet`
- Tables: `tennis_players`, `tennis_player_aliases`, `tennis_player_identity_review`, `tennis_events`, `tennis_event_provider_ids`, `tennis_event_markets`, `tennis_event_outcomes`, `tennis_event_odds_history`
- The existing Cloudflare GitHub-pipeline trigger remains the scheduler. The provider refresh workflow calls `POST /sync` before the public JSON export.

## Endpoints

- `GET /health` — Worker configuration and NeonDB connectivity.
- `GET /discover?horizon_hours=48` — eligible future singles matches.
- `GET /preview?horizon_hours=48&limit=5` — market/selection preview, read-only.
- `GET /probe-markets?match_id=bc:31782616` — inspect one match's markets.
- `POST /sync?horizon_hours=48` — authenticated ingestion.

The sync endpoint requires `Authorization: Bearer <SYNC_TOKEN>`. Set the Worker secret `SYNC_TOKEN` and the GitHub Actions repository secret `LVBET_SYNC_TOKEN` to the same value. The GitHub workflow skips this provider with a notice until the repository secret is configured.

## Deployment

Use `wrangler.lvbet.production.toml`. Production deployment is manual through the `Deploy LVBet provider Worker (production)` workflow and requires `confirm_production=true`.

The Worker uses a PostgreSQL advisory lock to prevent overlapping sync writes. It stores raw provider payloads and inserts into odds history only when a decimal quote changes.
