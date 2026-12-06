from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import psycopg
from psycopg.rows import dict_row

from src.player_identity_merge import merge_player_identity


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Preview or execute an explicitly approved canonical player merge."
    )
    parser.add_argument("--survivor", required=True, help="Canonical UUID to retain")
    parser.add_argument("--duplicate", required=True, help="Duplicate UUID to tombstone")
    parser.add_argument(
        "--approval-json",
        help="Path to a human-reviewed JSON approval with reviewer, reason and two independent evidence records",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Apply inside one transaction. Without this flag the command is read-only.",
    )
    args = parser.parse_args()

    approval = None
    if args.approval_json:
        approval = json.loads(Path(args.approval_json).read_text(encoding="utf-8"))
    if args.apply and not approval:
        parser.error("--apply requires --approval-json")

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL or DATABASE_URL")

    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.transaction():
            if not args.apply:
                conn.execute("SET TRANSACTION READ ONLY")
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT
                         EXISTS (
                           SELECT 1 FROM information_schema.columns
                           WHERE table_schema='public'
                             AND table_name='tennis_players'
                             AND column_name='merged_into_player_id'
                         ) AS merge_column_ready,
                         to_regclass('public.tennis_player_identity_merges') IS NOT NULL
                           AS audit_table_ready"""
                )
                schema = cur.fetchone()
                if not schema["merge_column_ready"] or not schema["audit_table_ready"]:
                    raise RuntimeError(
                        "Player merge migration is not installed. Apply "
                        "db/migrations/20261206_player_identity_merge_guard.sql first."
                    )
                result = merge_player_identity(
                    cur,
                    args.survivor,
                    args.duplicate,
                    approval=approval or {},
                    apply=args.apply,
                )
        if args.apply:
            conn.commit()
        print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
