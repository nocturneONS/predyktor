# PREDYKTOR ML v2 — Unified Dataset

This is an isolated first implementation. It does not modify ML v1, production
inference, or existing model artifacts.

## Build
```bash
python run_ml_v2_dataset.py
```
Outputs in `training/ml_v2/`:
- `unified_matches.csv` — accepted normalized match records;
- `rejected_rows.csv` — excluded rows with reasons;
- `qa_report.json` — source and quality counts.

## Sources
Legacy: `archiwum/ATP`, `archiwum/WTA`, `archiwum/Challanger`, and
`archiwum/Qualify` when present. New archives:
`data/archives/atp-2026.csv` and `data/archives/wta-2026.csv`.

The lexicographically smaller canonical player ID is side A.
`target_a_win=1` means A won. New-format names resolve only by exact normalized
legacy name when unique, or by a manually reviewed mapping in
`data/player_aliases_ml_v2.json`. Unknown/ambiguous identities are rejected.

New-format `winner_odds`/`loser_odds` are outcome-oriented and excluded.
Post-match statistics and MTO are stored under `postmatch_*`; duration is
metadata, not a feature. Missing historical advanced stats remain missing.
This stage builds a normalized event table only; no model is trained.

## Important
The new ATP archive includes abbreviated names, which may not match the legacy
full-name index. Inspect `rejected_rows.csv` and add only independently verified
aliases. Do not use fuzzy matching for player identity.
