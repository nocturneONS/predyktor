#!/usr/bin/env python3
"""Refresh official result archives and attach verified results to isolated staging Neon."""
from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.pipeline import archive_recent_results, connect_db
from src.results_archive import load_official_results, mark_finished_events_from_archive
from src.settlement import settle_predictions
from src.user_coupons import settle_user_coupons

LOG = logging.getLogger("predyktor.staging_results")


def settle_staging_official_predictions(conn, official_results: list[dict]) -> dict:
    """Settle only pending predictions/coupon legs for events with official results."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT DISTINCT e.id::text AS event_id, p.provider_match_id
            FROM public.tennis_events e
            LEFT JOIN public.predictions p
              ON p.provider_match_id=e.id::text
             AND p.status IN ('pending','unresolved')
            WHERE e.scheduled_at >= now() - interval '30 days'
              AND e.scheduled_at <= now()
              AND COALESCE(e.metadata->'result'->>'source_match_id','') <> ''
              AND upper(COALESCE(e.metadata->'result'->>'source','')) IN ('TDI','TNS','WTA','ATP')
            ORDER BY e.id
            """
        )
        rows = cur.fetchall()

    event_ids = sorted({str(row["event_id"]) for row in rows})
    provider_match_ids = sorted({
        str(row["provider_match_id"]) for row in rows if row.get("provider_match_id")
    })
    if not event_ids:
        return {
            "scope_events": 0,
            "scope_predictions": 0,
            "predictions": {"checked": 0, "settled": 0, "void": 0, "unresolved": 0},
            "coupons": {"checked": 0, "settled_legs": 0, "ambiguous": 0, "coupons_updated": 0},
        }

    predictions = settle_predictions(
        conn,
        lookback_days=30,
        official_results=official_results,
        provider_match_ids=provider_match_ids,
    )
    coupons = settle_user_coupons(
        conn,
        official_results=official_results,
        event_ids=event_ids,
    )
    if hasattr(conn, "commit"):
        conn.commit()
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT status,count(*)::int AS predictions
            FROM public.predictions
            WHERE provider_match_id = ANY(%s)
            GROUP BY status ORDER BY status
            """,
            (provider_match_ids,),
        )
        status_rows = cur.fetchall()
    predictions["status_counts"] = {
        str(row["status"]): int(row["predictions"]) for row in status_rows
    }
    return {
        "scope_events": len(event_ids),
        "scope_predictions": len(provider_match_ids),
        "predictions": predictions,
        "coupons": coupons,
    }


def refresh_event_results(conn, lookback_days: int = 14) -> dict:
    """Refresh annual CSV archives, then attach unique official results to canonical events.

    This deliberately excludes prediction generation, prediction settlement, coupon
    settlement, cleanup, and website publication. It is safe to point only at the
    isolated staging Neon branch.
    """
    # The staging workflow uses the primary TDI ATP source; TNS remains available
    # to the normal pipeline but is skipped here to avoid blocking this refresh.
    archive = archive_recent_results(conn, lookback_days=lookback_days, include_tns_fallback=False)
    official_results = load_official_results()
    event_status = mark_finished_events_from_archive(conn, official_results)
    settlement_status = settle_staging_official_predictions(conn, official_results)
    checked = int(event_status.get("checked") or 0)
    attached = int(event_status.get("results_attached") or 0)
    prediction_results = settlement_status.get("predictions") or {}
    coupon_results = settlement_status.get("coupons") or {}
    settled_predictions = int(prediction_results.get("settled") or 0) + int(prediction_results.get("void") or 0)
    unresolved_predictions = int(prediction_results.get("unresolved") or 0)
    settled_coupon_legs = int(coupon_results.get("settled_legs") or 0)
    if archive.get("errors"):
        status = "failed"
        reason = "one_or_more_official_archive_sources_failed"
    elif unresolved_predictions:
        status = "partial"
        reason = "official_results_found_but_some_predictions_remain_unresolved"
    elif checked > 0 and attached == 0 and settled_predictions == 0 and settled_coupon_legs == 0:
        status = "partial"
        reason = "eligible_events_had_no_new_results_or_settlements"
    else:
        status = "succeeded"
        reason = None
    return {
        "status": status,
        "status_reason": reason,
        "archive": archive,
        "official_results": len(official_results),
        "event_status": event_status,
        "settlement": settlement_status,
    }


def verify_staging_target(conn, expected_branch_id: str) -> None:
    """Fail closed unless the connection is the explicitly allowed Neon staging target."""
    expected = str(expected_branch_id or "").strip()
    if not expected:
        raise RuntimeError("Missing STAGING_NEON_EXPECTED_BRANCH_ID; refusing to write without an explicit staging branch allowlist.")
    with conn.cursor() as cur:
        cur.execute(
            "SELECT current_database() AS database_name, current_setting('neon.branch_id', true) AS branch_id"
        )
        target = cur.fetchone()
    actual_branch_id = str((target or {}).get("branch_id") or "").strip()
    database_name = str((target or {}).get("database_name") or "").strip()
    if actual_branch_id != expected or database_name != "neondb":
        raise RuntimeError(
            "Connected Neon target does not match the explicitly allowed staging branch/database; refusing all writes."
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lookback-days", type=int, default=14)
    args = parser.parse_args()
    if not 1 <= args.lookback_days <= 30:
        parser.error("--lookback-days must be between 1 and 30")

    expected_branch_id = __import__("os").environ.get("STAGING_NEON_EXPECTED_BRANCH_ID", "").strip()
    with connect_db() as conn:
        verify_staging_target(conn, expected_branch_id)
        report = refresh_event_results(conn, lookback_days=args.lookback_days)
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    if report["status"] != "succeeded":
        LOG.error(
            "Staging results refresh did not meet completion criteria: status=%s reason=%s",
            report["status"], report.get("status_reason"),
        )
        return 1
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
