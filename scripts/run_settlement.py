#!/usr/bin/env python3
"""Standalone MoviOdds settlement job; does not refresh archives or create predictions."""
from __future__ import annotations

import json
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from psycopg.types.json import Jsonb
from src.pipeline import (
    connect_db,
    ensure_schema,
    env_required,
    export_website_data,
    refresh_mto_alerts,
    settle_from_moviodds,
)
from src.strategy_ledger import run_strategy_cycle

LOG = logging.getLogger("predyktor.settlement")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)


def main() -> int:
    env_required("NEON_DATABASE_URL")
    env_required("MOVIODDS_API_KEY")
    run_id = None

    with connect_db() as conn:
        try:
            ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO prediction_runs(status,metrics) VALUES ('running',%s) RETURNING id",
                    (Jsonb({"job": "standalone_settlement"}),),
                )
                run_id = cur.fetchone()["id"]
            conn.commit()

            # Keep old pending/unresolved records intact; this job only settles matches.
            settlement = settle_from_moviodds(conn, cleanup_expired=False)
            try:
                mto_alerts = refresh_mto_alerts(conn)
            except Exception as exc:
                mto_alerts = {}
                LOG.warning("MTO source unavailable; strategy history backfill will not apply MTO exclusions: %s", exc)
            strategy = run_strategy_cycle(conn, mto_alerts)
            website = export_website_data(conn, mto_alerts)
            metrics = {
                "job": "standalone_settlement",
                "settlement": settlement,
                "strategy": strategy,
                "website": website,
                "mto_matched_players": len(mto_alerts),
            }
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE prediction_runs SET status='succeeded',finished_at=now(),metrics=%s,error=NULL WHERE id=%s",
                    (Jsonb(metrics), run_id),
                )
            conn.commit()
            LOG.info("Standalone settlement succeeded: %s", json.dumps(metrics, ensure_ascii=False))
            return 0
        except Exception as exc:
            conn.rollback()
            if run_id is not None:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE prediction_runs SET status='failed',finished_at=now(),error=%s WHERE id=%s",
                        (str(exc)[:4000], run_id),
                    )
                conn.commit()
            LOG.exception("Standalone settlement failed: %s", exc)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
