from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import psycopg
from psycopg.rows import dict_row

from src.efortuna import discover_fixtures, fetch_markets, sync_fixture

LOG = logging.getLogger("predyktor.efortuna.catalog")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Discover and synchronize eFortuna tennis prematch singles fixtures"
    )
    parser.add_argument(
        "--time-filters",
        default="today,tomorrow",
        help="Comma-separated eFortuna filters (today,tomorrow)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Discover fixtures and print their names without writing to Neon",
    )
    args = parser.parse_args()
    time_filters = tuple(dict.fromkeys(x.strip() for x in args.time_filters.split(",") if x.strip()))
    if not time_filters:
        raise ValueError("At least one time filter is required")

    discovery = discover_fixtures(time_filters=time_filters)
    fixtures = discovery["fixtures"]
    summary = {
        "provider": "efortuna",
        "time_filters": list(time_filters),
        "discovery": discovery["stats"],
        "fixtures_discovered": len(fixtures),
        "fixtures_synced": 0,
        "fixtures_unresolved_identity": 0,
        "fixtures_without_markets": 0,
        "errors": 0,
    }

    if args.dry_run:
        summary["dry_run_fixtures"] = [
            {"id": row.get("id"), "name": row.get("name"),
             "category": row.get("categorySeoName"),
             "tournament": row.get("tournamentSeoName"),
             "startDatetime": row.get("startDatetime")}
            for row in fixtures
        ]
        print(json.dumps(summary, ensure_ascii=False))
        return 0

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")

    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        for fixture in fixtures:
            try:
                markets = fetch_markets(str(fixture["id"]))
                markets = [row for row in markets if row.get("kind") == "PREMATCH"]
                if not markets:
                    summary["fixtures_without_markets"] += 1
                    LOG.info("No prematch markets for %s (%s)", fixture.get("name"), fixture["id"])
                    continue
                category = str(fixture.get("categorySeoName") or "tenis")
                tournament = str(fixture.get("tournamentSeoName") or "")
                slug = str(fixture.get("seoName") or "")
                source_url = (
                    "https://www.efortuna.pl/zaklady-bukmacherskie/tenis/"
                    f"{category}/{tournament}/{slug}?tab=offer"
                )
                result = sync_fixture(conn, fixture, markets, source_url=source_url)
                if result.get("status") == "unresolved_player_identity":
                    summary["fixtures_unresolved_identity"] += 1
                    LOG.warning(
                        "Queued unresolved identity for %s (%s): %s",
                        fixture.get("name"), fixture["id"],
                        result.get("unresolved_players", []),
                    )
                    continue
                summary["fixtures_synced"] += 1
                LOG.info(
                    "Synced %s (%s): %s markets, %s outcomes",
                    fixture.get("name"), fixture["id"],
                    result["markets_saved"], result["outcomes_saved"],
                )
            except Exception:
                summary["errors"] += 1
                LOG.exception("Failed to synchronize eFortuna fixture %s", fixture.get("id"))

    print(json.dumps(summary, ensure_ascii=False))
    return 1 if summary["errors"] else 0


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    raise SystemExit(main())
