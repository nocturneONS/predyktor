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
    archive = archive_recent_results(conn, lookback_days=lookback_days)
    official_results = load_official_results()
    event_status = mark_finished_events_from_archive(conn, official_results)
    return {
        "status": "partial" if archive.get("errors") else "succeeded",
        "archive": archive,
        "official_results": len(official_results),
        "event_status": event_status,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lookback-days", type=int, default=14)
    args = parser.parse_args()
    if not 1 <= args.lookback_days <= 30:
        parser.error("--lookback-days must be between 1 and 30")

    expected_branch_id = __import__("os").environ.get("STAGING_NEON_EXPECTED_BRANCH_ID", "").strip()
    if not expected_branch_id:
        raise RuntimeError("Missing STAGING_NEON_EXPECTED_BRANCH_ID; refusing to write without an explicit staging branch allowlist.")

    with connect_db() as conn:
        # Neon exposes the actual branch ID as a PostgreSQL setting. Verify the
        # connected database before any archive or event writes are attempted.
        with conn.cursor() as cur:
            cur.execute(
                "SELECT current_database() AS database_name, current_setting('neon.branch_id', true) AS branch_id"
            )
            target = cur.fetchone()
        actual_branch_id = str((target or {}).get("branch_id") or "").strip()
        database_name = str((target or {}).get("database_name") or "").strip()
        if actual_branch_id != expected_branch_id or database_name != "neondb":
            raise RuntimeError(
                "Connected Neon target does not match the explicitly allowed staging branch/database; refusing all writes."
            )
        report = refresh_event_results(conn, lookback_days=args.lookback_days)
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    if report["status"] == "partial":
        LOG.warning("Some official archive sources failed; successful results were still attached.")
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
