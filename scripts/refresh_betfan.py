from __future__ import annotations

import argparse
import json
import logging
import os
import sys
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
    args = parser.parse_args()

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        ensure_schema(conn)
        if args.postprocess_only:
            catalog = {"skipped": "provider ingestion is handled by the Cloudflare Worker"}
            refresh = {"skipped": "mapped outcomes are refreshed by the Cloudflare Worker"}
            discovery = {"skipped": "prediction mapping is handled by the Cloudflare Worker"}
            logging.info("Postprocess-only mode: no BETFAN provider requests will be made.")
        else:
            try:
                catalog = sync_daily_catalog(conn)
                refresh = refresh_stored_outcomes(conn)
                discovery = sync_selected_predictions(conn, only_unmapped=True)
            except Exception as exc:
                conn.rollback()
                logging.warning("BETFAN refresh/discovery failed; retaining last committed prices: %s", exc)
                catalog = {"error": str(exc)}
                refresh = {"error": str(exc)}
                discovery = {"error": str(exc)}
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
