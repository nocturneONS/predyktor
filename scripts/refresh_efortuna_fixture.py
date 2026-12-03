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

from src.efortuna import sync_fixture_slug


def main() -> int:
    parser = argparse.ArgumentParser(description="Synchronize one eFortuna tennis fixture by SEO slug")
    parser.add_argument("--slug", required=True, help="Fixture slug from the eFortuna match URL")
    parser.add_argument("--url", help="Original eFortuna match URL for provenance")
    args = parser.parse_args()
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        result = sync_fixture_slug(conn, args.slug, source_url=args.url)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
