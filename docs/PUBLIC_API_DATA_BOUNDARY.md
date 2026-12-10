# Public API data boundary

The `predyktor-public-api` Worker is a public delivery layer for prepared JSON snapshots only.

## Public routes

- `GET /health` — reports service status and confirms `database_access: false`.
- `GET /snapshot/manifest` — reads `current/manifest.json` from the `PUBLIC_SNAPSHOTS` R2 bucket.
- `GET /snapshot/odds` — reads the odds object referenced by the current manifest.
- `GET /snapshot/odds/catalogue` — reads the catalogue object referenced by the current manifest.

Legacy `GET /odds` and `GET /odds/catalogue` routes return HTTP 410 and point callers to the corresponding snapshot routes.

## Data boundary

- The public Worker has no Neon client, no `NEON_DATABASE_URL` binding, and no SQL queries.
- Public frontend data is generated upstream, published to R2, and served as static JSON objects.
- The public Worker does not expose database queries or credentials.
- The authenticated User API remains a separate service for account-specific and administrative operations.

R2 snapshots are public by design. Only data approved for public display should be included in the published snapshot. Private profiles, coupon details, account data, API tokens, and database connection strings must never be written to these objects.
