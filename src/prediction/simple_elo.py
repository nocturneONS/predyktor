"""Prosty model zwycięzcy meczu tenisowego: Elo + Elo na nawierzchni + ranking.

Kandydat do porównań, NIE jest podłączony do pipeline'u ani do strony.
Stałe Elo przyjęte z góry (bez strojenia), wagi dopasowane regresją logistyczną.
Mecze z tą samą datą turnieju nie wpływają na siebie nawzajem.
"""
from __future__ import annotations

import csv
import math
from collections import defaultdict
from itertools import groupby
from pathlib import Path

START = 1500.0
FIT_FROM, FIT_BEFORE = "20220101", "20260101"
MIN_FIT_ROWS = 500


def _number(value: object) -> float | None:
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def _k(matches: int) -> float:
    return 250.0 / (matches + 5) ** 0.4


def _expected(a: float, b: float) -> float:
    return 1.0 / (1.0 + 10 ** ((b - a) / 400.0))


class Ratings:
    def __init__(self) -> None:
        self.elo: dict = defaultdict(lambda: START)
        self.matches: dict = defaultdict(int)

    def features(self, a: str, b: str, surface: str | None, rank_a: object, rank_b: object) -> list[float]:
        """Różnice A minus B. Bez nawierzchni zastępuje ją Elo ogólne, bez rankingu jest 0."""
        overall = (self.elo[a] - self.elo[b]) / 400.0
        on_surface = (self.elo[(a, surface)] - self.elo[(b, surface)]) / 400.0 if surface else overall
        ra, rb = _number(rank_a), _number(rank_b)
        return [overall, on_surface, math.log(rb / ra) if ra and rb else 0.0]

    def update(self, day: list[tuple[str, str, str | None, int]]) -> None:
        """Wyniki jednego dnia naraz, liczone od ocen sprzed tego dnia. Ostatnie pole: 1 = wygrał A."""
        delta: dict = defaultdict(float)
        played: dict = defaultdict(int)
        for a, b, surface, won in day:
            for key_a, key_b in [(a, b)] + ([((a, surface), (b, surface))] if surface else []):
                error = won - _expected(self.elo[key_a], self.elo[key_b])
                delta[key_a] += _k(self.matches[key_a]) * error
                delta[key_b] -= _k(self.matches[key_b]) * error
                played[key_a] += 1
                played[key_b] += 1
        for key, value in delta.items():
            self.elo[key] += value
            self.matches[key] += played[key]


def replay(path: Path) -> tuple[Ratings, list[dict]]:
    """Odtwarza archiwum (training/*_training.csv) i zwraca cechy sprzed każdego meczu."""
    with Path(path).open(encoding="utf-8-sig", newline="") as handle:
        rows = sorted(csv.DictReader(handle), key=lambda r: r["tourney_date"])
    ratings, output = Ratings(), []
    for day, group in groupby(rows, key=lambda r: r["tourney_date"]):
        batch = list(group)
        for r in batch:
            output.append({
                "date": day, "level": r["competition_level"], "won": int(r["target_a_win"]), "row": r,
                "x": ratings.features(r["player_a_id"], r["player_b_id"], r["surface"] or None,
                                      r["a_rank_pre"], r["b_rank_pre"]),
            })
        ratings.update([(r["player_a_id"], r["player_b_id"], r["surface"] or None, int(r["target_a_win"]))
                        for r in batch])
    return ratings, output


def probability(weights: list[float], x: list[float]) -> float:
    z = sum(w * v for w, v in zip(weights, x))
    return 1.0 / (1.0 + math.exp(-max(-35.0, min(35.0, z))))


def fit(rows: list[dict]) -> list[float]:
    """Regresja logistyczna bez wyrazu wolnego: zamiana stron A i B daje dokładnie 1 - p."""
    import numpy as np

    x = np.array([r["x"] for r in rows])
    y = np.array([r["won"] for r in rows], dtype=float)
    w = np.zeros(x.shape[1])
    for _ in range(40):
        p = 1 / (1 + np.exp(-x @ w))
        w += np.linalg.solve((x * (p * (1 - p))[:, None]).T @ x + 1e-3 * np.eye(len(w)), x.T @ (y - p) - 1e-3 * w)
    return w.tolist()


def fit_levels(rows: list[dict]) -> dict[str, list[float]]:
    levels = {}
    for level in sorted({r["level"] for r in rows}):
        chosen = [r for r in rows if r["level"] == level and FIT_FROM <= r["date"] < FIT_BEFORE]
        if len(chosen) >= MIN_FIT_ROWS:
            levels[level] = fit(chosen)
    return levels
