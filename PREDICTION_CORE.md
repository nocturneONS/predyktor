# PREDYKTOR — prediction core

This directory contains the ATP/WTA prediction core and market interpretation logic migrated selectively from `darthsitharian/darkhorses`.

## Included
- Frozen ATP and WTA logistic-model artifacts from DarkHorses.
- Leakage-aware feature generation based on the current `archiwum/` CSV layout.
- Neon canonical-player IDs are bridged to archive player IDs using tour-scoped `predyktor_archive:ATP` / `predyktor_archive:WTA` identities. Legacy unscoped IDs are accepted only when the ID is unique across archive tours; a canonical profile appearing in both ATP and WTA active fixtures is not auto-mapped.
- Alias-based archive resolution requires a unique exact normalized name or a unique full-token-order match. Initials and partial-name similarity are never used to assign a model history.
- A lightweight inference engine that replays only matches before the requested match date.
- Decimal-odds to no-vig market probabilities and the original market interpretation rules.
- A retraining script that fits on the full generated history. It does not create validation/test splits or test reports.

## Data sources
The feature builder reads the existing files under:
- `archiwum/ATP/*.csv`
- `archiwum/WTA/*.csv`
- `archiwum/Challanger/*.csv` (mapped to ATP Challenger)
- `archiwum/Qualify/*.csv` (mapped to ATP qualifying)

No match archive files are copied into this project. WTA Challenger/WTA 125 history is not currently present in the target archive, so those events are not added to WTA training data by this importer.

## Prepare local feature tables
Generated training tables are local working files and should not be committed:
```bash
python scripts/build_training_datasets.py
```
This creates `training/atp_training.csv` and `training/wta_training.csv`.

## Optional retraining
The frozen models are already included. To replace them using the current archive:
```bash
python scripts/train_models.py
```
This trains on all generated rows, without test/validation calculations.

## Inference API
Use `src.prediction.engine.predict_match(...)`. Player IDs must match the IDs in the CSV archive. `player_a_id` and `player_b_id` are internally sorted to preserve the original model's target orientation. Competition levels:
- ATP: `ATP_TOUR`, `ATP_CHALLENGER`, `ATP_QUALIFYING`
- WTA: `WTA_TOUR`

Surface values should match the archive values (normally Hard, Clay, Grass). Odds are decimal prices. When both odds are supplied, the response includes no-vig market probabilities, model edge, and the original market interpretation.

## Important
The copied frozen models were trained in the source repository against the same 40-feature schema. The archive importer preserves that schema, but the current target archive has a different coverage and may yield a different distribution. Re-training is an explicit operation, not automatic. Verify model calibration and profitability separately before using the outputs for staking decisions.
