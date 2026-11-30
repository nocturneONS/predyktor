#!/usr/bin/env python3
"""Explicitly reset only the simulated strategy ledger for the 2026-12-01 restart.

Dry-run is the default. Production data is changed only when both --apply and
--confirm-reset STRATEGY-LEDGER-2026-12-01 are supplied.
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.pipeline import connect_db, ensure_schema, env_required
from src.strategy_ledger import STARTING_BANKROLL, STRATEGIES, STRATEGY_EFFECTIVE_FROM

CONFIRMATION = "STRATEGY-LEDGER-2026-12-01"
LOG = logging.getLogger("predyktor.strategy_reset")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="execute the destructive strategy-only reset")
    parser.add_argument("--confirm-reset", default="", help="required exact confirmation token")
    args = parser.parse_args()

    if args.apply and args.confirm_reset != CONFIRMATION:
        parser.error(f"--apply requires --confirm-reset {CONFIRMATION}")

    env_required("NEON_DATABASE_URL")
    with connect_db() as conn:
        ensure_schema(conn)
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) AS count FROM strategy_bets")
            bets_before = int(cur.fetchone()["count"])
            cur.execute("SELECT count(*) AS count FROM strategy_paths")
            paths_before = int(cur.fetchone()["count"])
            cur.execute("SELECT count(*) AS count FROM predictions")
            predictions_before = int(cur.fetchone()["count"])

            if not args.apply:
                print("DRY RUN — no rows changed")
                print(f"Would delete strategy_bets: {bets_before}")
                print(f"Would delete strategy_paths: {paths_before}")
                print("Would preserve predictions and all match/training archives.")
                print(f"Would initialize Hades, Zeus and Hera at {STARTING_BANKROLL} J each.")
                print(f"Effective start: {STRATEGY_EFFECTIVE_FROM.isoformat()} (2026-12-01 00:00 Europe/Warsaw)")
                print("Re-run with --apply --confirm-reset " + CONFIRMATION)
                return 0

            cur.execute("DELETE FROM strategy_bets")
            cur.execute("DELETE FROM strategy_paths")
            for strategy in STRATEGIES:
                cur.execute(
                    """INSERT INTO strategy_accounts(strategy, starting_bankroll, effective_from, updated_at)
                       VALUES (%s, %s, %s, now())
                       ON CONFLICT (strategy) DO UPDATE
                       SET starting_bankroll=EXCLUDED.starting_bankroll,
                           effective_from=EXCLUDED.effective_from,
                           updated_at=now()""",
                    (strategy, STARTING_BANKROLL, STRATEGY_EFFECTIVE_FROM),
                )

        conn.commit()

    print("Strategy ledger reset completed.")
    print("Deleted: strategy_bets and strategy_paths.")
    print(f"Preserved: {predictions_before} prediction rows and all match/training archives.")
    print("Initialized: Hades 1000 J, Zeus 1000 J, Hera 1000 J.")
    print("Stakes are uncapped; Hades and Hera retain independent ×2 loss progressions.")
    print(f"Effective start: {STRATEGY_EFFECTIVE_FROM.isoformat()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
