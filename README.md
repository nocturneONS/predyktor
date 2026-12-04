# PREDYKTOR

Private tennis prediction engine and production data pipeline: MoviOdds → ATP/WTA models → NeonDB → public dashboard.

The public dashboard is hosted separately in [nocturneONS/predyktor-www](https://github.com/nocturneONS/predyktor-www). This private repository retains prediction models, source archives, feature engineering and the pipeline.

See [docs/PIPELINE.md](docs/PIPELINE.md) for setup, secrets, matching rules and metrics.

See [docs/PROVIDER_ONBOARDING_RELIABILITY.md](docs/PROVIDER_ONBOARDING_RELIABILITY.md) before adding or deploying any bookmaker/provider. It captures mandatory batching, Cloudflare limits, retry, provider isolation and end-to-end acceptance rules.

See [docs/STRATEGY_LEDGER.md](docs/STRATEGY_LEDGER.md) for the permanent Hades / Zeus / Hera bet ledger, independent 1,000 J starting bankrolls, uncapped stakes and progression paths.

Models in models/ are frozen artifacts; automated jobs do not retrain them.
