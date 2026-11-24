# PREDYKTOR

Production tennis prediction pipeline: MoviOdds → ATP/WTA models → NeonDB → GitHub Pages.

See [docs/PIPELINE.md](docs/PIPELINE.md) for setup, secrets, matching rules and metrics.

Models in `models/` are used as frozen artifacts; automated jobs do not retrain them.
