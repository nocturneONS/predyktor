# STS read-only WebSocket probe

This is an isolated diagnostic Worker. It is not part of the odds orchestrator and has no database, Hyperdrive, cron trigger, or write endpoint.

## Purpose

Verify from the Cloudflare Workers runtime whether STS accepts a short-lived WebSocket session and the observed `i_pl` subscription. The probe captures only a bounded number of small frame summaries and never persists provider data.

## Endpoints

- `GET /health` — public configuration status; does not contact STS.
- `GET /probe?capture_seconds=8` — read-only upstream probe using standard Worker egress; requires `Authorization: Bearer <PROBE_TOKEN>`.
- `GET /probe-vpc?capture_seconds=8` — same index probe routed through the existing PREDYKTOR Gateway VPC egress binding; requires the same bearer token.
- `GET /probe-events?event_ids=f3864378,f3916650&capture_seconds=8` — subscribes to 1–5 event-detail channels using the observed `f_f{event_id}_pl` channel naming; requires the bearer token.
- `GET /probe-events-vpc?event_ids=f3864378&capture_seconds=8` — same event-detail probe through Gateway VPC egress.
- Event IDs must include the leading `f` and match examples such as `f3864378`; the endpoint rejects malformed IDs and more than five IDs.
- `capture_seconds` is an integer from 3 to 12. The probe also ends after 1.5 seconds without a new message.
- At most eight frames are summarized. Each sample is truncated to 1,200 characters.

## Upstream protocol

- WebSocket URL: `wss://www.sts.pl/sbk/api/sbk`
- Index subscription: `{"t":1,"u":[{"s":"i_pl","n":0}]}`
- Event-detail subscription observed in the supplied HAR: `{"t":1,"u":[{"s":"f_f3864378_pl","n":0}]}`. Multiple event channels are sent in the same `u` array.
- Handshake headers mirrored from the successful Chrome capture: `Upgrade: websocket`, `Origin`, `Pragma: no-cache`, `Sec-GPC: 1`, and the observed Chrome `User-Agent`. The Workers runtime generates the handshake key, version, and negotiated extensions; the probe explicitly requests the WebSocket upgrade. The probe intentionally does not send `Referer`, `Accept`, or cookies because they were absent from the supplied successful browser request.

The protocol shape and non-runtime-managed handshake headers are based on the supplied successful browser capture. Runtime connectivity from Cloudflare remains subject to verification.

## Safety

- No database binding.
- No NeonDB connection.
- No writes or mutations.
- No cron trigger.
- The only VPC binding is the existing `EGRESS` network binding used by the iForBet Worker; no private database or internal service is exposed to the probe.
- No cookies, Authorization header, API keys, or browser session data are sent to STS.
- The probe token is a Cloudflare Worker secret and must not be committed.
- The endpoint is not exposed to the orchestrator.

## Deploy and test

Set the secret:

```bash
npx wrangler secret put PROBE_TOKEN --config wrangler.sts.probe.toml
npx wrangler deploy --config wrangler.sts.probe.toml
```

Check health:

```bash
curl -fsS https://predyktor-sts-probe.<account-subdomain>.workers.dev/health
```

Run the index or event-detail probe without putting the token in shell history:

```bash
read -s PROBE_TOKEN
curl -fsS -H "Authorization: Bearer $PROBE_TOKEN" \
  "https://predyktor-sts-probe.<account-subdomain>.workers.dev/probe?capture_seconds=8"
# Compare with Gateway VPC egress:
# "https://predyktor-sts-probe.<account-subdomain>.workers.dev/probe-vpc?capture_seconds=8"
# Test event details (replace with event IDs currently visible in the index):
# "https://predyktor-sts-probe.<account-subdomain>.workers.dev/probe-events-vpc?event_ids=f3864378,f3916650&capture_seconds=8"
unset PROBE_TOKEN
```

## Acceptance criteria

1. Cloudflare completes the WebSocket handshake.
2. STS accepts the `i_pl` subscription.
3. At least one data frame arrives and is valid JSON. If the upgrade is rejected, the response includes a small allowlist of upstream response headers (`server`, `cf-ray`, `via`, `content-type`, `retry-after`, `x-cache`) to aid diagnosis; it does not expose cookies.
4. The Worker closes the socket after the bounded capture window.
5. The response confirms `database_touched=false` and `writes_performed=false`.

A successful index probe confirms only index-channel connectivity. A successful event-detail probe confirms the requested event channels and the data returned during the bounded capture; it does not prove complete market coverage or the final ingestion design.
