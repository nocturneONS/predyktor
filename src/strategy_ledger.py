"""Generate strategy picks using current prices from the bookmaker locked at prediction time.

The model/market comparison is frozen on first odds. Current prices are read only
for the selected bookmaker and never trigger a new model prediction.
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
    """Return a strategy pick only when the frozen model/first-odds rules qualify."""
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

    # A strategy quote must come from the same bookmaker selected for first odds.
    # No provider fallback or cross-bookmaker price mixing is allowed here.
    quote = (row.get("strategy_odds") or {}).get(strategy) or {}
    odds = _decimal(quote.get("odds"))
    if odds is None or odds <= 1:
        return None
    probability = _decimal(row.get("model_probability_a" if model_side == "A" else "model_probability_b"))
    return {
        "odds": float(odds),
        "oddsSource": quote.get("source") or row.get("odds_bookmaker"),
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
    """Read current odds for the bookmaker/outcomes frozen in the prediction record."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT p.id, p.provider_match_id, p.kickoff_utc, p.tour, p.player_a, p.player_b,
                      p.model_probability_a, p.model_probability_b, p.market_probability_a,
                      p.market_probability_b, p.model_favorite_side, p.market_favorite_side,
                      p.best_of, p.source_payload->>'odds_bookmaker' AS odds_bookmaker,
                      oa.odds AS current_odds_a, ob.odds AS current_odds_b,
                      GREATEST(oa.updated_at, ob.updated_at) AS current_odds_updated_at
               FROM predictions p
               LEFT JOIN tennis_event_outcomes oa
                 ON oa.id = NULLIF(p.source_payload->>'outcome_id_a', '')::bigint
               LEFT JOIN tennis_event_outcomes ob
                 ON ob.id = NULLIF(p.source_payload->>'outcome_id_b', '')::bigint
               WHERE p.provider='tennis_events'
                 AND p.status='pending' AND p.kickoff_utc > now()
               ORDER BY p.kickoff_utc, p.id"""
        )
        rows = cur.fetchall()

    for row in rows:
        side = row.get("model_favorite_side")
        current_odds = row.get("current_odds_a") if side == "A" else row.get("current_odds_b")
        price = _decimal(current_odds)
        if price is None or price <= 1:
            row["strategy_odds"] = {}
            continue
        player = row.get("player_a") if side == "A" else row.get("player_b")
        updated_at = row.get("current_odds_updated_at")
        row["strategy_odds"] = {
            "hera": {
                "odds": float(price),
                "source": row.get("odds_bookmaker"),
                "updated_at": updated_at.isoformat() if hasattr(updated_at, "isoformat") else updated_at,
                "market": "match_winner",
                "selection": f"{player} to win",
            }
        }
    return generate_strategy_picks(rows, mto_alerts)
