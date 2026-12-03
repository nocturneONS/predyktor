# eFortuna catalogue synchronization

The automated refresh discovers tennis fixtures from the eFortuna offer API instead of requiring a manually supplied fixture slug.

## Confirmed discovery flow

1. `GET /offer/structure/api/v1_0/sport/ufo:sprt:0x/tournaments?categories=true&timeFilter={today|tomorrow}`
   returns the current catalogue, categories, and tournament records.
2. For each requested category tournament exposing the `MATCHES` feature:
   `GET /offer/structure/api/v1_0/tournament/{tournamentId}/matches?timeFilter={today|tomorrow}`
   returns a `fixtures[]` array with provider fixture IDs, participants, start time, status, and market availability.
3. For each active prematch singles fixture:
   `GET /offer/markets/api/v1_0/fixture/{fixtureId}/markets`
   returns the detailed market and outcome records consumed by the existing persistence adapter.

The implementation deduplicates fixture IDs across date filters, excludes doubles tournaments, and only synchronizes fixtures marked `PREMATCH`, `ACTIVE`, and `hasMarkets=true`. Provider IDs remain opaque and player identity continues to be handled by the central player registry.

## Categories

The discovery allowlist is `atp`, `wta`, `wta-125-x`, and `atp-challenger`. A tournament is queried only when the live catalogue advertises the `MATCHES` feature.

In the supplied HAR catalogue snapshot, ATP and WTA category records were marked `OUTRIGHTS` rather than `MATCHES`. Therefore the adapter deliberately does not treat outright records as match fixtures. ATP/WTA match coverage will activate automatically if the catalogue exposes tournament records in those categories with `MATCHES`; the supplied HARs directly demonstrated match discovery for ATP Challenger. WTA 125 is present as a match category in the catalogue.

## Schedule

The dedicated GitHub Actions workflow runs at these UTC base slots:

- 02:14
- 06:39
- 10:52
- 14:12
- 18:39
- 22:07

Each run waits a cryptographically randomized 0–35 minutes before making requests. These slots and the jitter windows are offset from the configured BETFAN refresh slots and the main four-hour pipeline. The workflow has its own concurrency group and does not modify either existing schedule.

## Manual validation

Run `scripts/refresh_efortuna_catalog.py --time-filters today,tomorrow --dry-run` to inspect discovered fixtures without writing to Neon. A normal run requires `NEON_DATABASE_URL`.
