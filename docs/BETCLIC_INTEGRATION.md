# Betclic Poland integration — read-only validation stage

## Status

The first implementation is a read-only Cloudflare Worker in the PREDYKTOR repository. It does not write to NeonDB and is not connected to the production Odds Orchestrator yet.

The implementation ports the gRPC-Web framing, manual protobuf encoding/decoding, and the two MatchService calls used by TapsHTS/betclic-api. Unlike the Python library, the Worker reads the first complete data frame and cancels the long-lived notification stream instead of waiting for the server to close it. The HAR shows a GetMatchWithNotification request remaining open for about 104 seconds, so waiting for response.arrayBuffer() is unsuitable for a scheduled ingestion Worker:

- GetMatchesBySportWithNotifications
- GetMatchWithNotification

## Poland configuration

The client uses the Polish site context:

- API host: offering.begmedia.com
- Origin and Referer: https://www.betclic.pl
- x-bg-regulation: PL
- x-bg-ref-regulator-zone: PL
- Accept-Language: pl-PL,pl;q=0.9
- protobuf locale: pl

The optional appversion header is not fabricated. It can be supplied through BETCLIC_APP_VERSION after the exact value is confirmed from a successful browser request.

## Read-only endpoints

- GET /health — worker and PL configuration.
- GET /discover?horizon_hours=48 — paginated tennis match discovery, prematch only.
- GET /preview?limit=1 — fetches details for up to three discovered matches and tests the default market bundle plus the observed category filters:
  - ca_ten_rslt
  - ca_ten_sts
  - ca_ten_gms
  - ca_ten_top

The filter names are treated as opaque API codes. Their exact market semantics have not yet been confirmed.

The staging Worker is pinned to Cloudflare placement region aws:eu-central-1 and uses the existing PREDYKTOR VPC network binding EGRESS (cf1:network) for outbound HTTP. This tests whether the previous direct Worker egress path was being blocked. This tests whether the previous 403 was caused by the US execution location observed in the first run; the production placement decision is still open.

## Safety boundary

- No database binding.
- No /sync endpoint.
- No prediction, ML, settlement, or strategy-ledger writes.
- No Cron Trigger; the existing PREDYKTOR Odds Orchestrator remains the only scheduler.
- This staging Worker is intentionally separate from production.

## Acceptance criteria before persistence integration

1. /health confirms PL locale/regulation.
2. /discover returns a valid event array, or a clear empty feed without a protocol error.
3. At least one real event can be fetched through GetMatchWithNotification.
4. Preview shows player names, market labels, selections, and decimal odds for the main winner market.
5. The same match and market identifiers remain stable across repeated previews.

Only after these checks should we add database persistence, provider mapping, and the feature-flagged Odds Orchestrator integration.
