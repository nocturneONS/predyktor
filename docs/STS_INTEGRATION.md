# STS tennis odds integration

STS is a separate Worker and is invoked by the existing odds aggregation workflow. It uses the Gateway VPC egress binding for the STS WebSocket, the `i_pl` index subscription and per-event `f_{event_id}_pl` detail subscriptions.

Allowed tennis categories are deliberately allowlisted: ATP (2), WTA (5), Challenger (70), WTA 125 (868). ITF, UTR, exhibition (77), and all other categories are excluded. Outright market 1240 is not a match and must never be written to tennis_events. Market 259 is the match-winner market.

The Worker is feature-flagged. It shares the existing tennis provider tables and the Superbet persistence adapter shape. Production writes remain disabled until a bounded preview and schema/market fixture validation pass.

## Safety
- No browser cookies or user sessions.
- No secrets in source control.
- No database writes while STS_ENABLED is false.
- No separate cron; the central odds orchestrator owns scheduling.
