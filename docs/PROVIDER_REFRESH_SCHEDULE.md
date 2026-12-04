# PREDYKTOR provider refresh schedule

The Cloudflare Worker `predyktor-github-pipeline-trigger` is the single scheduler for the production provider pipeline. GitHub Actions remains the orchestrator and dashboard publisher.

## Production schedule

Cloudflare Cron Triggers are evaluated in UTC. To preserve the intended local Warsaw schedule across daylight-saving changes, the trigger runs a lightweight check every hour at minute 05 and dispatches GitHub Actions only when the scheduled timestamp falls in one of these `Europe/Warsaw` hours:

- 01:05
- 05:05
- 09:05
- 13:05
- 17:05
- 21:05

This produces six pipeline runs per day, spaced four hours apart in Warsaw local time. The hourly trigger itself does not call provider APIs or access NeonDB.

## Ownership

- Cloudflare Cron Worker: schedule gate and GitHub workflow dispatch only.
- GitHub Actions: orchestration, bounded provider Worker requests, status collection, strategy post-processing, exports and dashboard publication.
- Provider Workers: provider API access and bounded, idempotent writes to NeonDB through Hyperdrive.
- NeonDB: shared persistence layer.

Do not add independent provider Cron Triggers while the central GitHub pipeline owns scheduling; this prevents duplicate ingestion cycles.
