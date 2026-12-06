# PREDYKTOR public odds API

Read-only endpoint used by the public dashboard.

## GET /odds

Returns current prematch match-winner odds and recorded price history for eFortuna, LVBet, Superbet and forBET (iForBet). The response contains one object per provider:

- `count`: number of matched upcoming events
- `events`: event ID, scheduled time, player names, tournament and `odds` keyed by `1` / `2`
- each side includes current `odds`, the first recorded price in `history` (one opening snapshot), and `updated_at`; the current value is stored separately in the outcome/current-odds table

The iForBet query uses the provider's main match-winner market (`gameType=6`, market name `Zwycięzca`) and only active selections (`status=100`) with decimal odds greater than 1. Player names come from the provider event's two participants. The endpoint does not expose live odds or non-match-winner markets.

The dashboard matches provider events to the main fixture by player pair and scheduled time; it does not use provider odds to alter model predictions. The odds history tables retain only the first valid price per outcome; current prices remain in the main outcome/current-odds tables.


Betclic Poland is included in `GET /odds` as `betclic`. The API returns upcoming prematch match-winner prices only, with current and previous prices plus recorded odds history. Discovery and ingestion are limited to a rolling 48-hour horizon.
