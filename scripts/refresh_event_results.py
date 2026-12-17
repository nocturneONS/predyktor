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

LOG = logging.getLogger("predyktor.staging_results")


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
    checked = int(event_status.get("checked") or 0)
    attached = int(event_status.get("results_attached") or 0)
    if archive.get("errors"):
        status = "failed"
        reason = "one_or_more_official_archive_sources_failed"
    elif checked > 0 and attached == 0:
        status = "partial"
        reason = "eligible_events_checked_but_no_official_results_attached"
    else:
        status = "succeeded"
        reason = None
    return {
        "status": status,
        "status_reason": reason,
        "archive": archive,
        "official_results": len(official_results),
        "event_status": event_status,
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
