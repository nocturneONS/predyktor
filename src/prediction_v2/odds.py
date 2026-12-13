"""Leakage-safe extraction of two-way pre-match match-winner odds."""
from __future__ import annotations
from collections import defaultdict
from datetime import timedelta
from src.prediction_v2.normalize import norm_name


def _dt(value):
    return value.to_pydatetime() if hasattr(value, "to_pydatetime") else value


def _candidate_names(row, side):
    values = [row.get(f"player_{side}_name")]
    aliases = row.get(f"player_{side}_aliases") or []
    if isinstance(aliases, str):
        aliases = [aliases]
    values.extend(aliases)
    return [norm_name(value).split() for value in values if value]


def _matches_player(observed, candidate):
    observed_tokens = norm_name(observed).split()
    candidate_tokens = candidate
    if not observed_tokens or not candidate_tokens:
        return False

    # A provider may omit middle names or reverse token order. Full tokens
    # must still belong to this participant; a surname-only label is allowed
    # only when it uniquely identifies one side of this specific match.
    observed_full = [token for token in observed_tokens if len(token) > 1]
    observed_initials = [token for token in observed_tokens if len(token) == 1]
    if observed_full and set(observed_full).issubset(set(candidate_tokens)):
        remaining = list(candidate_tokens)
        for token in observed_full:
            if token in remaining:
                remaining.remove(token)
        for initial in observed_initials:
            match = next((token for token in remaining if token.startswith(initial)), None)
            if match is None:
                return False
            remaining.remove(match)
        return True
    return False


def _side(row):
    outcome_names = [
        row.get("outcome_name"),
        row.get("long_name"),
        row.get("payload_name"),
    ]
    sides = []
    for side in ("a", "b"):
        candidates = _candidate_names(row, side)
        if any(_matches_player(outcome, candidate)
               for outcome in outcome_names if outcome
               for candidate in candidates):
            sides.append(side.upper())
    return sides[0] if len(sides) == 1 else None

def build_prematch_market_snapshots(rows, cutoff_minutes=5, max_pair_skew_minutes=15):
    """Rows are read-only Neon joins; map provider labels to unique canonical sides using confirmed aliases and full-token evidence."""
    if cutoff_minutes < 0 or max_pair_skew_minutes < 0:
        raise ValueError("cutoffs must be non-negative")
    groups, rejected = defaultdict(list), defaultdict(int)
    for row in rows:
        if row.get("approved_market_kind") != "match_winner":
            rejected["not_approved_match_winner"] += 1
            continue
        start, observed = _dt(row.get("scheduled_at")), _dt(row.get("observed_at"))
        if start is None or observed is None:
            rejected["missing_timestamp"] += 1
            continue
        if observed >= start - timedelta(minutes=cutoff_minutes):
            rejected["inside_start_cutoff"] += 1
            continue
        try:
            price = float(row.get("odds"))
        except (TypeError, ValueError):
            price = 0
        if price <= 1:
            rejected["invalid_price"] += 1
            continue
        side = _side(row)
        if side is None:
            rejected["unresolved_outcome_name"] += 1
            continue
        key = (str(row["event_id"]), str(row["provider"]), str(row["market_id"]))
        groups[key].append({**row, "_observed": observed, "_price": price, "_side": side})
    snapshots = []
    for (event_id, provider, market_id), candidates in groups.items():
        latest = {}
        for item in candidates:
            side = item["_side"]
            if side not in latest or item["_observed"] > latest[side]["_observed"]:
                latest[side] = item
        if set(latest) != {"A", "B"}:
            rejected["incomplete_two_way_market"] += 1
            continue
        a, b = latest["A"], latest["B"]
        skew = abs((a["_observed"] - b["_observed"]).total_seconds()) / 60
        if skew > max_pair_skew_minutes:
            rejected["snapshot_pair_too_far_apart"] += 1
            continue
        odds_a, odds_b = a["_price"], b["_price"]
        raw_a, raw_b = 1 / odds_a, 1 / odds_b
        total = raw_a + raw_b
        snapshots.append({
            "event_id": event_id, "provider": provider, "market_id": market_id,
            "market_name": a.get("market_name") or b.get("market_name"),
            "scheduled_at": _dt(a["scheduled_at"]).isoformat(),
            "observed_at_a": a["_observed"].isoformat(), "observed_at_b": b["_observed"].isoformat(),
            "odds_a": odds_a, "odds_b": odds_b,
            "market_probability_a": raw_a / total, "market_probability_b": raw_b / total,
            "overround": total - 1,
            "snapshot_skew_minutes": round(skew, 3),
            "minutes_before_start_a": round((_dt(a["scheduled_at"]) - a["_observed"]).total_seconds() / 60, 2),
            "minutes_before_start_b": round((_dt(b["scheduled_at"]) - b["_observed"]).total_seconds() / 60, 2),
        })
    snapshots.sort(key=lambda x: (x["event_id"], x["provider"], x["market_id"]))
    return snapshots, {
        "input_rows": len(rows), "valid_market_snapshots": len(snapshots),
        "rejected_rows_by_reason": dict(rejected), "cutoff_minutes_before_start": cutoff_minutes,
        "max_pair_skew_minutes": max_pair_skew_minutes,
        "side_mapping": "unique participant match using canonical name and confirmed aliases; order-independent full-token/initial compatibility",
        "probability_method": "two-way proportional de-vig",
    }
