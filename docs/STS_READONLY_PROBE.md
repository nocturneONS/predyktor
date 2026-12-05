# STS read-only WebSocket probe

This is an isolated diagnostic Worker. It is not part of the odds orchestrator and has no database, Hyperdrive, cron trigger, or write endpoint.

## Purpose

Verify from the Cloudflare Workers runtime whether STS accepts a short-lived WebSocket session and the observed `i_pl` subscription. The probe captures only a bounded number of small frame summaries and never persists provider data.

## Endpoints

- `GET /health` — public configuration status; does not contact STS.
- `GET /probe?capture_seconds=8` — read-only upstream probe; requires `Authorization: Bearer <PROBE_TOKEN>`.
- `capture_seconds` is an integer from 3 to 12. The probe also ends after 1.5 seconds without a new message.
- At most eight frames are summarized. Each sample is truncated to 1,200 characters.

## Upstream protocol

- WebSocket URL: `wss://www.sts.pl/sbk/api/sbk`
- Subscription: `{"t":1,"u":[{"s":"i_pl","n":0}]}`
- Handshake headers mirrored from the successful Chrome capture: `Origin`, `Pragma: no-cache`, `Sec-GPC: 1`, and the observed Chrome `User-Agent`. The Workers runtime owns the WebSocket protocol headers (`Sec-WebSocket-Key`, `Sec-WebSocket-Version`, extensions, and `Upgrade`); these are not manually forged. The probe intentionally does not send `Referer`, `Accept`, or cookies because they were absent from the supplied successful browser request.

The protocol shape and non-runtime-managed handshake headers are based on the supplied successful browser capture. Runtime connectivity from Cloudflare remains subject to verification.

## Safety

- No database binding.
- No NeonDB connection.
- No writes or mutations.
- No cron trigger.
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

Run the probe without putting the token in shell history:

```bash
read -s PROBE_TOKEN
curl -fsS -H "Authorization: Bearer $PROBE_TOKEN" \
  "https://predyktor-sts-probe.<account-subdomain>.workers.dev/probe?capture_seconds=8"
unset PROBE_TOKEN
```

## Acceptance criteria

1. Cloudflare completes the WebSocket handshake.
2. STS accepts the `i_pl` subscription.
3. At least one data frame arrives and is valid JSON. If the upgrade is rejected, the response includes a small allowlist of upstream response headers (`server`, `cf-ray`, `via`, `content-type`, `retry-after`, `x-cache`) to aid diagnosis; it does not expose cookies.
4. The Worker closes the socket after the bounded capture window.
5. The response confirms `database_touched=false` and `writes_performed=false`.

A successful probe only confirms index-channel connectivity. It does not yet prove event-detail subscriptions, complete market coverage, or the final ingestion design.
