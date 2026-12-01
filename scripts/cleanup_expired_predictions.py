#!/usr/bin/env python3
"""Run the lightweight PREDYKTOR 72-hour prediction cleanup."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.pipeline import cleanup_expired_predictions, connect_db


def main() -> int:
    with connect_db() as conn:
        result = cleanup_expired_predictions(conn)
    print(
        "PREDYKTOR cleanup complete: "
        f"deleted={result['expired_deleted']} "
        f"strategy_bets_voided={result['strategy_bets_voided']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
