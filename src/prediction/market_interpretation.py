"""Deterministic market-selection rules for Dark Horse Radar.

Probabilities are decimals. The no-vig market favorite is the reference side;
the model is compared against that same player to determine confidence bands.
This module selects markets only. It does not calculate derivative-market
probabilities or claim that a quoted price represents value.
"""
from __future__ import annotations

from typing import Any


MID_MIN = 0.509
STRONG_MIN = 0.700


def _validate_probability(value: float, field: str) -> float:
    value = float(value)
    if not 0.0 <= value <= 1.0:
        raise ValueError(f"{field} must be between 0 and 1")
    return value


def _validate_odds(value: float, field: str) -> float:
    value = float(value)
    if value <= 1.0:
        raise ValueError(f"{field} must be greater than 1.0")
    return value


def _confidence_band(probability: float) -> str | None:
    """Return the user's probability band for the named favorite."""
    if probability < MID_MIN:
        return None
    if probability < STRONG_MIN:
        return "mid"
    return "strong"


def interpret_match(
    *,
    player_a: str,
    player_b: str,
    model_p_a: float,
    model_p_b: float,
    market_p_a: float,
    market_p_b: float,
    odds_a: float,
    odds_b: float,
) -> dict[str, Any]:
    """Select only the market suggestions allowed by the strategy rules."""
    model_p_a = _validate_probability(model_p_a, "model_p_a")
    model_p_b = _validate_probability(model_p_b, "model_p_b")
    market_p_a = _validate_probability(market_p_a, "market_p_a")
    market_p_b = _validate_probability(market_p_b, "market_p_b")
    odds_a = _validate_odds(odds_a, "odds_a")
    odds_b = _validate_odds(odds_b, "odds_b")

    if abs(model_p_a + model_p_b - 1.0) > 0.015:
        raise ValueError("model probabilities must sum to approximately 1")
    if abs(market_p_a + market_p_b - 1.0) > 0.015:
        raise ValueError("market probabilities must sum to approximately 1")

    model_probs = {"A": model_p_a, "B": model_p_b}
    market_probs = {"A": market_p_a, "B": market_p_b}
    odds = {"A": odds_a, "B": odds_b}
    names = {"A": player_a, "B": player_b}
    edge = {"A": model_p_a - market_p_a, "B": model_p_b - market_p_b}

    # The no-vig market probability identifies the market favorite. This is
    # consistent with the probabilities being compared, even if rounded odds
    # happen to be nearly equal.
    favorite_side = "A" if market_p_a >= market_p_b else "B"
    underdog_side = "B" if favorite_side == "A" else "A"
    model_favorite_side = "A" if model_p_a >= model_p_b else "B"

    # Value means the model selects the market underdog and assigns it a
    # higher probability than the no-vig market does.
    underdog_value = (
        model_favorite_side == underdog_side
        and edge[underdog_side] > 0
    )

    suggestions: list[dict[str, str]] = []
    if underdog_value:
        profile = "value_underdog"
        signal = "underdog_value"
        interpreted_side = underdog_side
        dog = names[underdog_side]
        suggestions = [
            {
                "market": "total_sets",
                "selection": "Total sets: 3",
                "risk_tier": "medium",
            },
            {
                "market": "match_winner",
                "selection": f"{dog} to win",
                "risk_tier": "higher",
            },
        ]
    else:
        interpreted_side = favorite_side
        favorite = names[favorite_side]
        dog = names[underdog_side]
        model_band = _confidence_band(model_probs[favorite_side])
        market_band = _confidence_band(market_probs[favorite_side])

        if model_band == "mid" and market_band == "mid":
            profile = "aligned_mid_range"
            signal = "aligned_mid_range"
            suggestions = [
                {
                    "market": "correct_score",
                    "selection": f"{favorite} 2:0",
                    "risk_tier": "higher",
                },
                {
                    "market": "set_handicap",
                    "selection": f"{dog} +1.5 sets",
                    "risk_tier": "lower",
                },
            ]
        elif model_band == "strong" and market_band == "strong":
            profile = "aligned_strong"
            signal = "aligned_strong"
            suggestions = [
                {
                    "market": "correct_score",
                    "selection": f"{favorite} 2:0",
                    "risk_tier": "medium",
                },
            ]
        elif model_band == "mid" and market_band == "strong":
            profile = "market_more_confident"
            signal = "market_model_disagreement_market_stronger"
            suggestions = [
                {
                    "market": "match_winner",
                    "selection": f"{favorite} to win",
                    "risk_tier": "lower",
                },
            ]
        elif model_band == "strong" and market_band == "mid":
            profile = "model_more_confident"
            signal = "market_model_disagreement_model_stronger"
            suggestions = [
                {
                    "market": "total_sets",
                    "selection": "Total sets: 3",
                    "risk_tier": "medium",
                },
                {
                    "market": "set_handicap",
                    "selection": f"{dog} +1.5 sets",
                    "risk_tier": "lower",
                },
            ]
        else:
            # Outside the explicitly requested 50.9%+ ranges, do not invent
            # a derivative bet from a weak or unclassified signal.
            profile = "below_confidence_threshold"
            signal = "no_recommendation"

    return {
        "signal": signal,
        "profile": profile,
        "interpreted_side": interpreted_side,
        "interpreted_player": names[interpreted_side],
        "model_probability": model_probs[interpreted_side],
        "market_probability": market_probs[interpreted_side],
        "probability_gap": edge[interpreted_side],
        "main_market_odds": odds[interpreted_side],
        "model_favorite_side": model_favorite_side,
        "market_favorite_side": favorite_side,
        "model_favorite_band": _confidence_band(model_probs[favorite_side]),
        "market_favorite_band": _confidence_band(market_probs[favorite_side]),
        "is_value": underdog_value,
        "suggestions": suggestions,
    }
