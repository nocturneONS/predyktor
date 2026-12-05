# iForBet proxy transport (experimental)

The iForBet Worker can route its read-only public REST requests through the proxy pool in
`config/iforbet-proxies.json`. The file is read from the private GitHub repository at runtime,
so editing the list does not require a Worker redeploy. A per-isolate cache keeps the last valid
configuration for 60 seconds and can use it for up to six hours if GitHub is temporarily unavailable.

## Editing the pool

Edit `config/iforbet-proxies.json` on the `main` branch.

- `primary` entries are rotated first.
- `backup` entries are used after all available primary entries are cooling down.
- Set `enabled` to `false` to temporarily remove an entry without deleting it.
- Use unique IDs and proxy URLs.
- Supported URL schemes: `http`, `https`, `socks5`, `socks5h`.
- The current validator accepts public IPv4 proxy endpoints only; provider gateway hostnames need an explicit code/config review before they are enabled.
- Do not put usernames, passwords, API keys, or other credentials in this file.

The worker cools down a proxy after HTTP 403/407, 429, 502/503/504, or a transport failure.
A successful 2xx/3xx response clears its cooldown. A 403 cooldown is 15 minutes, a 429 cooldown
is two minutes, and transport/502–504 cooldown is five minutes.

## GitHub token required

The repository is private. Create a fine-grained GitHub token with **Contents: read** access to
only `nocturneONS/predyktor`, then add it to repository Actions secrets as:

- `IFORBET_PROXY_GITHUB_TOKEN`

The production deploy workflow copies it to the iForBet Worker secret named
`GITHUB_CONFIG_TOKEN`. Never commit the token or put it in the JSON file.

## Transport

The Worker uses `tunnelfetch` with Cloudflare's `cloudflare:sockets` TCP socket factory.
This is necessary because Workers' standard `fetch()` has no proxy option, and the native
`startTls()` path cannot validate TLS inside a CONNECT tunnel. The package implements TLS and
certificate verification in userland and has extensive tests, but its own security policy says it
has **not had an external security audit**. This integration is experimental and should remain
limited to public, read-only iForBet endpoints. Do not send bookmaker login credentials, cookies,
or private user data through the free proxy pool.

Databay also documents a separate backconnect gateway at `gw.databay.co:8888`. Its gateway handles
HTTP CONNECT traffic and rotates exits on new connections; the Databay REST API is the control plane
for proxy users, quotas, usage and allowlists, not the traffic relay itself. That gateway is not yet
enabled in this pool because it requires account proxy credentials and a separate secret-backed
configuration. Its advertised 1 GB trial lasts seven days, requires a card, and automatic top-ups
must be disabled to avoid later charges.

## Rollback

Set all proxy entries to disabled only after replacing them with a valid route. To disable proxy
transport completely, revert the proxy transport commit and restore the previous direct EGRESS
fetch implementation. The orchestrator's `IFORBET_ENABLED` flag remains independent and must not
be enabled until proxy discovery and bounded sync have been verified.
