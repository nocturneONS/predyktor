"""Generate Hades, Zeus and Hera picks from current predictions.

This module deliberately has no betting ledger: it does not persist picks,
stakes, progressions, bankrolls, outcomes, ROI or strategy statistics.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import re
import unicodedata
from typing import Any

STRATEGIES = ("hades", "zeus", "hera")


def _decimal(value: Any) -> Decimal | None:
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def _normalize_player_name(value: Any) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def candidate_for(strategy: str, row: dict) -> dict | None:
    """Return a strategy pick only when its original model/market rules qualify."""
    if strategy not in STRATEGIES:
        return None
    model_side = row.get("model_favorite_side")
    market_side = row.get("market_favorite_side")
    if model_side not in ("A", "B") or market_side not in ("A", "B") or model_side == market_side:
        return None

    model = _decimal(row.get("model_probability_a"))
    market = _decimal(row.get("market_probability_a"))
    if model is None or market is None:
        return None
    gap = abs(model - market)
    if strategy == "hades" and not (Decimal("0.05") <= gap < Decimal("0.15")):
        return None
    if strategy == "zeus":
        try:
            best_of = int(row.get("best_of") or 3)
        except (TypeError, ValueError):
            return None
        if best_of != 3 or not (Decimal("0.15") <= gap < Decimal("0.25")):
            return None
    if strategy == "hera" and not (Decimal("0.05") <= gap < Decimal("0.25")):
        return None

    quote = (row.get("betfan_odds") or {}).get(strategy) or {}
    odds = _decimal(quote.get("odds"))
    if odds is None or odds <= 1:
        return None
    probability = _decimal(row.get("model_probability_a" if model_side == "A" else "model_probability_b"))
    return {
        "odds": float(odds),
        "oddsSource": "betfan",
        "oddsUpdatedAt": quote.get("updated_at"),
        "market": quote.get("market"),
        "selection": quote.get("selection"),
        "edgeGap": float(gap),
        "modelProbability": float(probability) if probability is not None else None,
    }


def generate_strategy_picks(rows: list[dict], mto_alerts: dict[str, int] | None = None) -> dict:
    """Generate upcoming strategy picks, excluding players with a recent MTO flag."""
    excluded = {_normalize_player_name(name) for name in (mto_alerts or {})}
    allocations: dict[str, dict] = {}
    for row in rows:
        if excluded and (
            _normalize_player_name(row.get("player_a")) in excluded
            or _normalize_player_name(row.get("player_b")) in excluded
        ):
            continue
        prediction_id = str(row.get("id") or "")
        if not prediction_id:
            continue
        for strategy in STRATEGIES:
            candidate = candidate_for(strategy, row)
            if candidate:
                allocations.setdefault(prediction_id, {})[strategy] = candidate
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "allocations": allocations,
    }


def export_strategy_data(conn, mto_alerts: dict[str, int] | None = None) -> dict:
    """Read current predictions and return picks; this function performs no writes."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, provider_match_id, kickoff_utc, tour, player_a, player_b,
                      model_probability_a, model_probability_b, market_probability_a,
                      market_probability_b, model_favorite_side, market_favorite_side,
                      best_of, betfan_odds
               FROM predictions
               WHERE status='pending' AND kickoff_utc > now()
               ORDER BY kickoff_utc, id"""
        )
        rows = cur.fetchall()
    return generate_strategy_picks(rows, mto_alerts)
