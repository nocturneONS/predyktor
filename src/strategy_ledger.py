"""Generate strategy picks using current prices from the bookmaker locked at prediction time.

The model/market comparison is frozen on first odds. Strategy prices are read
from the same selected provider event in NeonDB and never trigger model inference.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import re
import unicodedata
from typing import Any

STRATEGIES = ("hades", "zeus", "hera")
OPEN_STATUSES = {"", "1", "active", "available", "open", "prematch", "true"}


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


def _name_key(value: Any) -> tuple[str, ...] | None:
    parts = _normalize_player_name(value).split()
    if len(parts) < 2 or any(len(part) < 2 for part in parts):
        return None
    return tuple(sorted(parts))


def _valid_current_outcome(outcome: dict) -> Decimal | None:
    if outcome.get("approved_selection") is not True:
        return None
    if str(outcome.get("display_status") or "").strip().casefold() not in OPEN_STATUSES:
        return None
    price = _decimal(outcome.get("odds"))
    return price if price is not None and price > 1 else None


def _quote(outcome: dict, row: dict, market: str, selection: str) -> dict | None:
    price = _valid_current_outcome(outcome)
    if price is None:
        return None
    updated_at = outcome.get("updated_at")
    return {
        "odds": float(price),
        "source": row.get("odds_bookmaker"),
        "updated_at": updated_at.isoformat() if hasattr(updated_at, "isoformat") else updated_at,
        "market": market,
        "selection": selection,
    }


def _strategy_quotes(row: dict) -> dict:
    quotes: dict[str, dict] = {}
    model_side = row.get("model_favorite_side")
    favorite_name = row.get("player_a") if model_side == "A" else row.get("player_b")

    # Hera always uses the current price of the exact main-market outcome
    # selected for this prediction. Its bookmaker/outcome IDs are immutable.
    winner_outcome = {
        "odds": row.get("current_odds_a") if model_side == "A" else row.get("current_odds_b"),
        "display_status": row.get("current_status_a") if model_side == "A" else row.get("current_status_b"),
        "approved_selection": row.get("current_approved_a") if model_side == "A" else row.get("current_approved_b"),
        "updated_at": row.get("current_odds_updated_at"),
    }
    winner_quote = _quote(winner_outcome, row, "match_winner", f"{favorite_name} to win")
    if winner_quote:
        quotes["hera"] = winner_quote

    markets = row.get("strategy_markets") or []
    hades_candidates = []
    zeus_candidates = []
    home_key = _name_key(row.get("provider_home_player_name"))
    favorite_key = _name_key(favorite_name)
    expected_score = "2:0" if home_key and favorite_key and home_key == favorite_key else (
        "0:2" if home_key and favorite_key else None
    )

    for market in markets:
        kind = str(market.get("kind") or "")
        specifiers = market.get("specifiers") or {}
        outcomes = market.get("outcomes") or []
        if kind == "total_sets":
            line = specifiers.get("line") or specifiers.get("total") or specifiers.get("value")
            if line is not None and _decimal(line) != Decimal("2.5"):
                continue
            for outcome in outcomes:
                label = _normalize_player_name(outcome.get("outcome_name"))
                if not any(term in label for term in ("powyzej 2 5", "over 2 5")):
                    continue
                quote = _quote(outcome, row, "total_sets", "Over 2.5 sets")
                if quote:
                    hades_candidates.append(quote)
        elif kind == "correct_score" and expected_score:
            for outcome in outcomes:
                label = str(outcome.get("outcome_name") or "").strip().replace("-", ":")
                score = re.search(r"(?<!\d)([0-2])\s*:\s*([0-2])(?!\d)", label)
                if not score or f"{score.group(1)}:{score.group(2)}" != expected_score:
                    continue
                quote = _quote(outcome, row, "correct_score", f"{favorite_name} {expected_score}")
                if quote:
                    zeus_candidates.append(quote)

    if len(hades_candidates) == 1:
        quotes["hades"] = hades_candidates[0]
    if len(zeus_candidates) == 1:
        quotes["zeus"] = zeus_candidates[0]
    return quotes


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
    """Read current markets from the exact bookmaker event locked at prediction time."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT p.id, p.provider_match_id, p.kickoff_utc, p.tour, p.player_a, p.player_b,
                      p.model_probability_a, p.model_probability_b, p.market_probability_a,
                      p.market_probability_b, p.model_favorite_side, p.market_favorite_side,
                      p.best_of, p.source_payload->>'odds_bookmaker' AS odds_bookmaker,
                      p.source_payload->>'provider_home_player_name' AS provider_home_player_name,
                      oa.odds AS current_odds_a, ob.odds AS current_odds_b,
                      oa.display_status AS current_status_a, ob.display_status AS current_status_b,
                      oa.approved_selection AS current_approved_a, ob.approved_selection AS current_approved_b,
                      GREATEST(oa.updated_at, ob.updated_at) AS current_odds_updated_at,
                      sm.markets AS strategy_markets
               FROM predictions p
               LEFT JOIN tennis_event_outcomes oa
                 ON oa.id = NULLIF(p.source_payload->>'outcome_id_a', '')::bigint
               LEFT JOIN tennis_event_outcomes ob
                 ON ob.id = NULLIF(p.source_payload->>'outcome_id_b', '')::bigint
               LEFT JOIN LATERAL (
                   SELECT jsonb_agg(
                       jsonb_build_object(
                           'kind', m.approved_market_kind,
                           'market_name', m.market_name,
                           'market_type_name', m.market_type_name,
                           'specifiers', m.specifiers,
                           'outcomes', (
                               SELECT jsonb_agg(jsonb_build_object(
                                   'outcome_name', o.outcome_name,
                                   'odds', o.odds,
                                   'display_status', o.display_status,
                                   'approved_selection', o.approved_selection,
                                   'updated_at', o.updated_at
                               ) ORDER BY o.id)
                               FROM tennis_event_outcomes o WHERE o.market_id=m.id
                           )
                       ) ORDER BY m.id
                   ) AS markets
                   FROM tennis_event_markets m
                   WHERE m.event_provider_id =
                       NULLIF(p.source_payload->>'provider_link_id', '')::bigint
               ) sm ON TRUE
               WHERE p.provider='tennis_events'
                 AND p.status='pending' AND p.kickoff_utc > now()
               ORDER BY p.kickoff_utc, p.id"""
        )
        rows = cur.fetchall()

    for row in rows:
        row["strategy_odds"] = _strategy_quotes(row)
    return generate_strategy_picks(rows, mto_alerts)
