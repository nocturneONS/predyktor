# PREDYKTOR provider refresh schedule

Cloudflare Cron Triggers are UTC-based. The central Worker therefore runs a lightweight check hourly at minute 05 and dispatches GitHub Actions only when the scheduled timestamp is in one of these `Europe/Warsaw` hours:

- 01:05
- 05:05
- 09:05
- 13:05
- 17:05
- 21:05

This preserves six runs per day, spaced four hours apart in Warsaw local time, including daylight-saving changes. The hourly gate does not call provider APIs or NeonDB.

GitHub Actions remains the single orchestrator. Provider Workers fetch provider data and perform bounded, idempotent NeonDB writes through Hyperdrive. Do not configure independent provider Cron Triggers while the central pipeline owns scheduling.
