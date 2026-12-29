# PREDYKTOR provider refresh schedule

The Cloudflare Worker `predyktor-odds-orchestrator` is the only scheduled entry point for bookmaker odds collection. Provider Workers, including BETFAN, do not have independent Cron Triggers.

## Central schedule

Since 2026-12-23 (owner decision) one shared batch for all sports runs every two hours: at minute 23 of every odd hour in `Europe/Warsaw` (01:23, 03:23 … 23:23), twelve runs per day. The Cron Trigger is hourly (`23 * * * *`, UTC); the Worker skips the other hours without calling provider APIs or NeonDB. On the two daylight-saving change days one gap is an hour shorter or longer.

## Provider execution

At a valid slot, the orchestrator creates one ordered provider-batch Cloudflare Workflow. That batch coordinates the configured provider Workflows: Betclic, BETFAN, eFortuna, LVBet, Superbet and STS. Provider-specific Workers perform discovery, bounded ingestion and NeonDB persistence.

The prediction-generation pipeline in GitHub Actions is a separate process. It consumes canonical fixtures and odds from NeonDB; it is not the bookmaker odds collector or scheduler.

Do not configure independent provider Cron Triggers or deploy the retired `provider-ingest` Worker. Any scheduling change must be made in the central orchestrator configuration and code, with deployment impact reviewed before merge.
