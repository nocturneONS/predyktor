from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from pathlib import Path

# Running this file directly sets sys.path[0] to scripts/, not the repository
# root. Add the project root so imports from the src package resolve in Actions.
PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import psycopg
from psycopg.rows import dict_row

from src.betfan import refresh_stored_outcomes, sync_daily_catalog, sync_selected_predictions
from src.pipeline import ensure_schema, export_website_data, refresh_mto_alerts
from src.strategy_ledger import run_strategy_cycle

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def main() -> int:
    parser = argparse.ArgumentParser(description="Refresh BETFAN data and downstream PREDYKTOR outputs.")
    parser.add_argument(
        "--postprocess-only",
        action="store_true",
        help="Skip provider ingestion; run MTO alerts, strategy ledger and dashboard export only.",
    )
    parser.add_argument(
        "--ingest-only",
        action="store_true",
        help="Refresh BETFAN provider data only; defer post-processing and dashboard export.",
    )
    args = parser.parse_args()
    if args.postprocess_only and args.ingest_only:
        parser.error("--postprocess-only and --ingest-only cannot be used together")

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        ensure_schema(conn)
        if args.postprocess_only:
            catalog = {"skipped": "provider ingestion was completed earlier in the GitHub Actions pipeline"}
            refresh = {"skipped": "mapped outcomes were refreshed in the earlier BETFAN pipeline stage"}
            discovery = {"skipped": "prediction mapping was completed in the earlier BETFAN pipeline stage"}
            logging.info("Postprocess-only mode: no BETFAN provider requests will be made.")
        else:
            try:
                phase_started = time.perf_counter()
                catalog = sync_daily_catalog(conn)
                logging.info("BETFAN phase_timing phase=daily_catalog elapsed_ms=%d",
                             round((time.perf_counter() - phase_started) * 1000))

                phase_started = time.perf_counter()
                refresh = refresh_stored_outcomes(conn)
                logging.info("BETFAN phase_timing phase=refresh_stored_outcomes elapsed_ms=%d",
                             round((time.perf_counter() - phase_started) * 1000))

                phase_started = time.perf_counter()
                discovery = sync_selected_predictions(conn, only_unmapped=True)
                logging.info("BETFAN phase_timing phase=sync_selected_predictions elapsed_ms=%d",
                             round((time.perf_counter() - phase_started) * 1000))
            except Exception as exc:
                conn.rollback()
                logging.exception("BETFAN refresh/discovery failed; aborting the provider pipeline")
                print(json.dumps({"provider": "betfan", "error": str(exc)}, ensure_ascii=False))
                return 1
            if catalog.get("category_failures", 0) > 0 or catalog.get("categories", 0) < 4:
                conn.rollback()
                logging.error("BETFAN catalog incomplete: %s", catalog)
                print(json.dumps({"provider": "betfan", "error": "incomplete_category_catalog", "catalog": catalog}, ensure_ascii=False))
                return 1
        if args.ingest_only:
            print(json.dumps({"catalog": catalog, "betfan": refresh, "discovery": discovery}, ensure_ascii=False))
            return 0
        try:
            mto_alerts = refresh_mto_alerts(conn)
        except Exception as exc:
            conn.rollback()
            logging.warning("MTO refresh failed: %s", exc)
            mto_alerts = {}
        strategy = run_strategy_cycle(conn, mto_alerts)
        website = export_website_data(conn, mto_alerts)
        conn.commit()
    print(json.dumps({"catalog": catalog, "betfan": refresh, "discovery": discovery, "strategy": strategy, "website": website}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
