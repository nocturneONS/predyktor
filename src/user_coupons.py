"""Official-result settlement for immutable user coupons."""
from __future__ import annotations

import logging
from collections import defaultdict
from datetime import date

from src.settlement import (
    _oriented_result,
    completed_score,
    fetch_atp_results,
    fetch_wta_results,
    find_match_candidates,
)

LOG = logging.getLogger("predyktor.user_coupons")


def classify_coupon_leg_result(prediction: dict, result: dict, selection_side: str) -> tuple[str, dict] | None:
    """Accept only a final official result with a complete score, or a void result."""
    if result.get("source_status") not in ("final", "F"):
        return None
    oriented = _oriented_result(prediction, result)
    result_type = str(oriented.get("result_type") or "")
    if result_type in ("walkover", "retirement"):
        return "void", oriented
    if result_type != "regular" or oriented.get("winner_side") not in ("A", "B"):
        return None
    score_a, score_b = oriented.get("set_score_a"), oriented.get("set_score_b")
    score = (score_a, score_b) if score_a is not None and score_b is not None else None
    if not completed_score(score, 3):
        return None
    status = "won" if oriented["winner_side"] == selection_side else "lost"
    return status, oriented


def calculate_coupon_outcome(legs: list[dict], stake: float) -> dict:
    """Pure calculation helper; pending legs keep a coupon open unless a loss is final."""
    statuses = [str(leg["result_status"]) for leg in legs]
    if "lost" in statuses:
        payout = 0.0
        status = "lost"
    elif all(value in ("won", "void") for value in statuses):
        if all(value == "void" for value in statuses):
            payout = float(stake)
            status = "void"
        else:
            total_odds = 1.0
            for leg in legs:
                if leg["result_status"] != "void":
                    total_odds *= float(leg["odds"])
            payout = round(float(stake) * total_odds, 2)
            status = "won"
    else:
        return {"status": "pending", "payout": None, "profit": None}
    return {"status": status, "payout": round(payout, 2), "profit": round(payout - float(stake), 2)}


def settle_user_coupons(conn) -> dict:
    """Resolve coupon legs against the same official ATP/WTA result sources as predictions.

    Only exact player pairs and a unique match within the existing one-day date
    tolerance are accepted. Ambiguous or missing results remain pending for retry.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT l.id,l.player_a,l.player_b,l.tournament_name,l.scheduled_at,
                   l.selection_side,l.odds,l.result_status,
                   CASE
                     WHEN upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%WTA%' THEN 'WTA'
                     WHEN upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%CHALLENGER%' THEN 'CHALLENGER'
                     ELSE 'ATP'
                   END AS tour
            FROM app_private.user_coupon_legs l
            JOIN public.tennis_events e ON e.id=l.event_id
            WHERE l.result_status='pending'
              AND l.scheduled_at <= now() - interval '6 hours'
            ORDER BY l.scheduled_at
            """
        )
        legs = cur.fetchall()

    grouped: dict[str, list[dict]] = defaultdict(list)
    for leg in legs:
        grouped[str(leg["tour"])].append(leg)

    checked = settled = ambiguous = 0
    source_errors: dict[str, str] = {}
    for tour, tour_legs in grouped.items():
        predictions = [{
            "kickoff_utc": leg["scheduled_at"],
            "player_a": leg["player_a"],
            "player_b": leg["player_b"],
            "tourney_name": leg.get("tournament_name") or "",
        } for leg in tour_legs]
        try:
            if tour == "WTA":
                dates = [leg["scheduled_at"].date() for leg in tour_legs]
                results = fetch_wta_results(min(dates), max(dates))
            else:
                results = fetch_atp_results(predictions, tour)
        except Exception as exc:
            source_errors[tour] = str(exc)
            LOG.warning("User coupon %s result source failed: %s", tour, exc)
            continue

        for leg in tour_legs:
            checked += 1
            prediction = {
                "kickoff_utc": leg["scheduled_at"],
                "player_a": leg["player_a"],
                "player_b": leg["player_b"],
            }
            candidates = find_match_candidates(prediction, results)
            if len(candidates) != 1:
                if len(candidates) > 1:
                    ambiguous += 1
                continue
            classified = classify_coupon_leg_result(prediction, candidates[0], leg["selection_side"])
            if classified is None:
                continue
            result_status, result = classified
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE app_private.user_coupon_legs
                    SET result_status=%s,official_winner=%s,official_score=%s,settled_at=now()
                    WHERE id=%s AND result_status='pending'
                    """,
                    (result_status, result.get("winner_name"), result.get("score_raw"), leg["id"]),
                )
                if cur.rowcount:
                    settled += 1

    with conn.cursor() as cur:
        cur.execute(
            """
            WITH rollup AS (
              SELECT c.id,c.stake,
                     COUNT(l.id)::int AS leg_count,
                     BOOL_OR(l.result_status='lost') AS has_loss,
                     BOOL_AND(l.result_status IN ('won','void')) AS all_resolved,
                     BOOL_AND(l.result_status='void') AS all_void,
                     EXP(SUM(LN(CASE WHEN l.result_status='void' THEN 1 ELSE l.odds END))) AS effective_odds
              FROM app_private.user_coupons c
              JOIN app_private.user_coupon_legs l ON l.coupon_id=c.id
              GROUP BY c.id,c.stake
            ), outcomes AS (
              SELECT id,
                CASE WHEN has_loss THEN 'lost'
                     WHEN all_resolved AND all_void THEN 'void'
                     WHEN all_resolved THEN 'won'
                     ELSE 'pending' END AS status,
                CASE WHEN has_loss THEN 0
                     WHEN all_resolved AND all_void THEN stake
                     WHEN all_resolved THEN ROUND(stake*effective_odds,2)
                     ELSE NULL END AS payout
              FROM rollup WHERE leg_count>0
            )
            UPDATE app_private.user_coupons c
            SET status=o.status,payout=o.payout,
                profit=CASE WHEN o.payout IS NULL THEN NULL ELSE o.payout-c.stake END,
                settled_at=CASE WHEN o.status IN ('won','lost','void') THEN COALESCE(c.settled_at,now()) ELSE NULL END
            FROM outcomes o
            WHERE c.id=o.id
              AND (c.status IS DISTINCT FROM o.status OR c.payout IS DISTINCT FROM o.payout)
            """
        )
        coupons_updated = cur.rowcount

    return {
        "checked": checked,
        "settled_legs": settled,
        "ambiguous": ambiguous,
        "coupons_updated": coupons_updated,
        "source_errors": source_errors,
    }
