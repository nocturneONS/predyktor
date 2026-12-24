#!/usr/bin/env python3
"""Porównanie na archiwum: obecny model (z nawierzchnią i bez) wobec prostego Elo. Nic nie zapisuje w bazie.

Najpierw: python scripts/build_training_datasets.py (wymaga numpy).
Mecze są późniejsze niż dane, na których uczono obecny model.
"""
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from src.prediction.engine import _sigmoid, load_model, transform  # noqa: E402
from src.prediction.simple_elo import fit_levels, probability, replay  # noqa: E402


def current(tour: str, row: dict) -> float:
    artifact = load_model(tour)
    model, x = artifact["model"], transform(row, artifact["preprocessor"])
    return _sigmoid(model["bias"] + sum(w * v for w, v in zip(model["weights"], x)))


def report(name: str, p: list[float], y: list[int]) -> None:
    hit = sum((a > 0.5) == (b == 1) for a, b in zip(p, y)) / len(y)
    loss = -sum(math.log(a if b else 1 - a) for a, b in zip(p, y)) / len(y)
    print(f"  {name:28s} {hit:6.1%}  logloss {loss:.4f}")


for tour in ("ATP", "WTA"):
    start = load_model(tour)["metrics"]["split_boundaries"]["test"]["min"].replace("-", "")
    _, rows = replay(ROOT / "training" / f"{tour.lower()}_training.csv")
    weights = fit_levels(rows)
    test = [r for r in rows if r["date"] >= start and r["level"] in weights and r["row"]["surface"]]
    y = [r["won"] for r in test]
    # Runda i hala zwykle nie są znane w pipeline, więc są puste u obu wariantów.
    known = [{**r["row"], "round": "", "indoor": ""} for r in test]
    print(f"{tour}: {len(test)} meczów od {start}")
    report("obecny bez nawierzchni", [current(tour, {k: "" if "surface" in k else v for k, v in r.items()}) for r in known], y)
    report("obecny z nawierzchnią", [current(tour, r) for r in known], y)
    report("prosty Elo + ranking", [probability(weights[r["level"]], r["x"]) for r in test], y)
