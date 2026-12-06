# PREDYKTOR provider refresh schedule

The Cloudflare Worker `predyktor-odds-orchestrator` is the only scheduled entry point for bookmaker odds collection. Provider Workers, including BETFAN, do not have independent Cron Triggers.

## Central schedule

Cloudflare Cron Triggers are UTC-based. The orchestrator is invoked at these UTC minutes every hour:

```text
7,12,23,34,41,52 * * * *
```

The Worker converts each scheduled timestamp to `Europe/Warsaw` and starts the provider batch only at these matching local slots:

- 01:07
- 05:23
- 09:41
- 13:12
- 17:34
- 21:52

This preserves six runs per day, spaced four hours apart in Warsaw local time, including daylight-saving changes. Other hourly invocations are skipped without calling provider APIs or NeonDB.

## Provider execution

At a valid slot, the orchestrator creates one ordered provider-batch Cloudflare Workflow. That batch coordinates the configured provider Workflows: Betclic, BETFAN, eFortuna, LVBet, Superbet and STS. Provider-specific Workers perform discovery, bounded ingestion and NeonDB persistence.

The prediction-generation pipeline in GitHub Actions is a separate process. It consumes canonical fixtures and odds from NeonDB; it is not the bookmaker odds collector or scheduler.

Do not configure independent provider Cron Triggers or deploy the retired `provider-ingest` Worker. Any scheduling change must be made in the central orchestrator configuration and code, with deployment impact reviewed before merge.
