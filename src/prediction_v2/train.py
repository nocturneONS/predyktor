"""Chronological ML v2 historical backtest and forward candidate training.

Train: through 2023; calibration: 2024; untouched test: 2025 onward.
After historical evaluation is frozen, the deployable candidate is refit on
all eligible observations available through the current date.
No bookmaker odds or outcome-derived odds fields are used.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
from datetime import date, datetime, timezone
from pathlib import Path

import joblib
import numpy as np
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, brier_score_loss, log_loss
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parents[2]
FEATURES_PATH = ROOT / "training" / "ml_v2" / "features.csv"
OUT_DIR = ROOT / "training" / "ml_v2" / "models"
TRAIN_END = date(2023, 12, 31)
CALIBRATION_YEAR = 2024
TEST_START = date(2025, 1, 1)
FEATURE_COLUMNS = [
    "elo_diff", "surface_elo_diff", "h2h_matches_prior", "h2h_a_win_rate",
    "rank_diff", "rank_points_diff",
    "diff_win_rate_last5", "diff_win_rate_last10", "diff_win_rate_last20",
    "diff_surface_matches_prior", "diff_surface_win_rate",
    "diff_days_since_last_match", "diff_matches_last7d", "diff_matches_last30d",
    "diff_last10_aces_avg", "diff_last10_double_faults_avg",
    "diff_last10_service_points_avg", "diff_last10_first_serve_in_rate",
    "diff_last10_first_serve_won_rate", "diff_last10_second_serves_won_avg",
    "diff_last10_break_points_saved_rate", "diff_last10_break_points_faced_avg",
    "diff_last10_service_games_avg",
]


def _probabilities(model: Pipeline, rows: list[dict]) -> np.ndarray:
    matrix = [[_float(row.get(column)) for column in FEATURE_COLUMNS] for row in rows]
    return model.predict_proba(matrix)[:, 1]


def _float(value):
    try:
        if value is None or str(value).strip() == "":
            return np.nan
        result = float(value)
        return result if math.isfinite(result) else np.nan
    except (TypeError, ValueError):
        return np.nan


def _sigmoid(values: np.ndarray) -> np.ndarray:
    clipped = np.clip(values, -35.0, 35.0)
    return 1.0 / (1.0 + np.exp(-clipped))


def apply_temperature(probabilities: np.ndarray, temperature: float) -> np.ndarray:
    clipped = np.clip(probabilities, 1e-7, 1.0 - 1e-7)
    logits = np.log(clipped / (1.0 - clipped))
    return _sigmoid(logits / temperature)


def fit_temperature(labels: list[int], probabilities: np.ndarray) -> float:
    y = np.asarray(labels, dtype=int)
    low, high = 0.25, 4.0
    for _ in range(80):
        left = low + (high - low) / 3.0
        right = high - (high - low) / 3.0
        loss_left = log_loss(y, apply_temperature(probabilities, left), labels=[0, 1])
        loss_right = log_loss(y, apply_temperature(probabilities, right), labels=[0, 1])
        if loss_left <= loss_right:
            high = right
        else:
            low = left
    return (low + high) / 2.0


def _is_true(value) -> bool:
    return str(value).strip().casefold() in ("true", "1", "yes")


def _group(row: dict) -> str:
    if str(row.get("competition_level", "")).upper() == "CHALLENGER":
        return "CHALLENGER"
    return str(row.get("tour", "")).upper()


def _metrics(labels: list[int], probabilities: np.ndarray) -> dict:
    y = np.asarray(labels, dtype=int)
    p = np.clip(probabilities, 1e-7, 1.0 - 1e-7)
    bins = []
    ece = 0.0
    for lower in np.linspace(0.0, 0.9, 10):
        upper = lower + 0.1
        mask = (p >= lower) & (p < upper if upper < 1.0 else p <= upper)
        if not mask.any():
            continue
        predicted, observed = float(p[mask].mean()), float(y[mask].mean())
        count = int(mask.sum())
        ece += count / len(y) * abs(predicted - observed)
        bins.append({"lower": round(float(lower), 2), "upper": round(float(upper), 2),
                     "count": count, "mean_predicted": predicted, "observed_win_rate": observed})
    return {
        "rows": len(y),
        "log_loss": float(log_loss(y, p, labels=[0, 1])),
        "brier_score": float(brier_score_loss(y, p)),
        "accuracy_50pct": float(accuracy_score(y, p >= 0.5)),
        "expected_calibration_error_10_bins": float(ece),
        "calibration_bins": bins,
    }


def _pipeline() -> Pipeline:
    return Pipeline([
        ("imputer", SimpleImputer(strategy="median", keep_empty_features=True)),
        ("scaler", StandardScaler()),
        ("model", LogisticRegression(C=0.1, max_iter=1500, solver="lbfgs", random_state=42)),
    ])


def _candidate_training_rows(segment: list[dict], cutoff: date | None = None) -> list[dict]:
    as_of = cutoff or date.today()
    return [row for row in segment if row["_date"] <= as_of]


def train() -> dict:
    if not FEATURES_PATH.exists():
        raise FileNotFoundError(f"Missing {FEATURES_PATH}; build ML v2 features first.")
    with FEATURES_PATH.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    dataset_hash = hashlib.sha256(FEATURES_PATH.read_bytes()).hexdigest()
    eligible = []
    for row in rows:
        if not _is_true(row.get("training_eligible")):
            continue
        try:
            match_date = date.fromisoformat(row["match_date"])
            label = int(row["target_a_win"])
        except (KeyError, ValueError, TypeError):
            continue
        if label not in (0, 1):
            continue
        row["_date"] = match_date
        row["_label"] = label
        eligible.append(row)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    metrics = {
        "dataset_sha256": dataset_hash,
        "split": {
            "train": f"<= {TRAIN_END.isoformat()}",
            "calibration": str(CALIBRATION_YEAR),
            "test": f">= {TEST_START.isoformat()}",
        },
        "feature_columns": FEATURE_COLUMNS,
        "odds_used": False,
        "segments": {},
        "policy": "Historical holdout is evaluated with the fixed train/calibration split. Forward candidates are refit on all eligible data available through the current date; nothing is promoted to production.",
    }
    test_predictions = []
    for group in ("ATP", "CHALLENGER", "WTA"):
        segment = [r for r in eligible if _group(r) == group]
        train_rows = [r for r in segment if r["_date"] <= TRAIN_END]
        calibration_rows = [r for r in segment if r["_date"].year == CALIBRATION_YEAR]
        test_rows = [r for r in segment if r["_date"] >= TEST_START]
        counts = {"eligible": len(segment), "train": len(train_rows),
                  "calibration": len(calibration_rows), "test": len(test_rows)}
        if min(counts["train"], counts["calibration"], counts["test"]) < 100:
            metrics["segments"][group] = {"status": "skipped_insufficient_rows", **counts}
            continue

        evaluation_model = _pipeline()
        x_train = [[_float(r.get(c)) for c in FEATURE_COLUMNS] for r in train_rows]
        y_train = [r["_label"] for r in train_rows]
        evaluation_model.fit(x_train, y_train)
        calibration_p = _probabilities(evaluation_model, calibration_rows)
        temperature = fit_temperature([r["_label"] for r in calibration_rows], calibration_p)
        test_p = apply_temperature(_probabilities(evaluation_model, test_rows), temperature)
        test_labels = [r["_label"] for r in test_rows]
        elo_p = np.asarray([
            1.0 / (1.0 + 10 ** (-_float(r.get("elo_diff")) / 400.0))
            if _float(r.get("elo_diff")) is not None else 0.5
            for r in test_rows
        ])
        segment_metrics = _metrics(test_labels, test_p)
        segment_metrics["baseline_50pct"] = _metrics(test_labels, np.full(len(test_rows), 0.5))
        segment_metrics["baseline_elo"] = _metrics(test_labels, elo_p)

        # Historical evaluation is now complete. Refit a forward candidate on
        # every eligible result available through today's date, including the
        # former holdout period. The saved holdout metrics remain untouched.
        final_rows = _candidate_training_rows(segment)
        final_model = _pipeline()
        final_x = [[_float(r.get(c)) for c in FEATURE_COLUMNS] for r in final_rows]
        final_y = [r["_label"] for r in final_rows]
        final_model.fit(final_x, final_y)
        train_through = max(r["_date"] for r in final_rows).isoformat()
        artifact = {
            "model": final_model, "temperature": temperature,
            "feature_columns": FEATURE_COLUMNS, "segment": group,
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "train_through": train_through, "dataset_sha256": dataset_hash,
            "artifact_version": "ml_v2_forward_candidate_2",
            "historical_evaluation": "fixed train through 2023, calibration 2024, test from 2025; candidate refit occurs only after test metrics are frozen",
        }
        joblib.dump(artifact, OUT_DIR / f"{group.lower()}_candidate.joblib")

        metrics["segments"][group] = {
            "status": "evaluated", **counts, "temperature": temperature,
            "historical_test": segment_metrics,
            "candidate_training_rows": len(final_rows),
            "candidate_train_through": train_through,
            "candidate_file": f"{group.lower()}_candidate.joblib",
        }
        for row, prob, elo_prob in zip(test_rows, test_p, elo_p):
            test_predictions.append({
                "match_id": row["match_id"], "match_date": row["match_date"],
                "tour": row["tour"], "competition_level": row["competition_level"],
                "player_a_id": row["player_a_id"], "player_b_id": row["player_b_id"],
                "target_a_win": row["_label"], "p_a_win": float(prob),
                "p_a_win_elo_baseline": float(elo_prob),
                "model_segment": group, "temperature": temperature,
            })

    (OUT_DIR / "historical_backtest_metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    if test_predictions:
        with (OUT_DIR / "historical_test_predictions.csv").open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(test_predictions[0]))
            writer.writeheader()
            writer.writerows(test_predictions)
    return metrics


if __name__ == "__main__":
    print(json.dumps(train(), indent=2))
