# PREDYKTOR public odds API

Read-only endpoints used by the public dashboard.

## GET /odds

Returns current prematch odds and available price history from the provider integrations exposed by the API. Provider results are grouped by provider and canonical event where a canonical match is available.

The API does not use bookmaker prices to alter model predictions. Model predictions and bookmaker odds remain separate data products.

## GET /odds/catalogue

Returns the bookmaker catalogue, including the dedicated BETFAN catalogue stored in NeonDB:

- `betfan_catalog_events`
- `betfan_catalog_markets`
- `betfan_catalog_outcomes`
- `betfan_catalog_odds_current`
- `betfan_catalog_odds_history`

BETFAN catalogue data is populated by the BETFAN provider Worker when invoked by the central odds orchestrator. It is odds-only and does not write to prediction or strategy tables.

## Architecture notes

- The public API is read-only; it does not trigger provider collection.
- The central odds orchestrator coordinates provider ingestion. BETFAN has no independent scheduled collection cycle.
- The BETFAN catalogue tables are part of the current public odds API and must not be treated as legacy prediction tables.
