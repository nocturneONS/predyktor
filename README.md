# PREDYKTOR

Private tennis prediction engine and production data pipeline: MoviOdds → ATP/WTA models → NeonDB → public dashboard.

The public dashboard is hosted separately in [nocturneONS/predyktor-www](https://github.com/nocturneONS/predyktor-www). This private repository retains prediction models, source archives, feature engineering and the pipeline.

See [docs/PIPELINE.md](docs/PIPELINE.md) for setup, secrets, matching rules and metrics.

Models in models/ are frozen artifacts; automated jobs do not retrain them.
