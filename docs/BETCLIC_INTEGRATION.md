# Betclic Poland integration — staging validated, production writes gated

## Current status

The Betclic PL gRPC-Web client is implemented in TypeScript in `workers/betclic/`. A dedicated staging Worker has successfully reached `offering.begmedia.com`, discovered tennis events, fetched real match details, and decoded Polish market names, selections, and decimal odds.

The latest staging run found 2 upcoming singles fixtures among 30 raw tennis records across 2 pages. It previewed Thomas Faurel–Geoffrey Blancaneaux (Chisinau 2 Challenger) before match start. The combined preview returned 27 normalized markets and 70 outcomes for that fixture. The category query results were:

| Query | Markets | Selections |
|---|---:|---:|
| default | 7 | 28 |
| `ca_ten_rslt` | 4 | 12 |
| `ca_ten_sts` | 7 | 28 |
| `ca_ten_gms` | 5 | 34 |

The `ca_ten_top` query duplicated the default bundle, so it is not included in the production request set. Market categories are merged and duplicate markets are deduplicated. Totals and handicaps are split into line-specific markets so that their line can be stored in `specifiers`.

The production discovery filter excludes past-started and live matches. The staging workflow now verifies a future prematch fixture when one is available and falls back to a past fixture only for parser diagnostics. The staging `POST /sync` gate was also tested and returned `403 writes_disabled`; no odds or event rows were written.

## Protocol and Poland configuration

- API host: `https://offering.begmedia.com`
- Service: `offering.access.api.MatchService`
- Methods:
  - `GetMatchesBySportWithNotifications`
  - `GetMatchWithNotification`
- Transport: gRPC-Web with protobuf framing.
- Origin and Referer: `https://www.betclic.pl`
- Regulation and regulator zone: `PL`
- Locale: `pl`
- Accept-Language: `pl-PL,pl;q=0.9`
- App version: `10.8.1-0`, confirmed from the successful browser request in the supplied HAR.

The Worker reads the first complete gRPC-Web data frame and cancels the long-lived notification stream. The HAR showed a `GetMatchWithNotification` request remaining open for about 104 seconds; waiting for `response.arrayBuffer()` would stall scheduled ingestion.

The protobuf decoder supports legacy group wire types as well as compressed gRPC-Web frames. The client also records frame diagnostics in staging previews.

## Worker endpoints

- `GET /health` — locale, app version, VPC, database, and write-gate status.
- `GET /transport` — staging-only outbound connectivity diagnostic.
- `GET /discover?horizon_hours=48` — paginated singles discovery; upcoming prematch fixtures only.
- `GET /preview?limit=1` — read-only market preview.
- `GET /preview?limit=1&include_past=true` — read-only parser validation when the feed has no upcoming fixture.
- `POST /sync` — implemented, but returns `403 writes_disabled` unless all Worker write flags are explicitly enabled. It also requires a bearer token and Hyperdrive.

The market category codes are treated as opaque API identifiers. The normalized market type IDs are PREDYKTOR-owned semantic identifiers such as `match_winner`, `total_games`, `games_handicap`, `total_sets`, and `exact_set_score`.

## PREDYKTOR integration and safety

- The Betclic adapter writes only odds/event-provider data through the existing canonical tennis event tables.
- Player resolution uses the shared `resolveCanonicalPlayer` identity layer.
- It does not touch predictions, ML, settlement, strategy ledger, or dashboard prediction exports.
- The production Worker config uses the existing Hyperdrive binding and VPC EGRESS network, but has `PROVIDER_MODE=preview`, `WRITE_ENABLED=false`, and `BETCLIC_ENABLED=false`.
- The central Odds Orchestrator has a Betclic provider block, but `BETCLIC_ENABLED=false`; it will skip Betclic.
- The staging Worker has no Hyperdrive binding and is configured read-only.
- No production Betclic Worker deployment or Betclic database write has been performed.
- The existing central Odds Orchestrator remains the only scheduler.

## Remaining acceptance checks before enabling production writes

1. Confirm a future prematch fixture appears in `/discover` and is not live.
2. Confirm merged market IDs and line specifiers remain stable across repeated previews.
3. Deploy the production Worker in read-only mode and verify `/health` and `/discover`.
4. Configure the Betclic sync token, then run one explicitly approved bounded write test.
5. Enable `BETCLIC_ENABLED` in the orchestrator only after the bounded write is verified.
