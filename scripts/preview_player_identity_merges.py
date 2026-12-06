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

from src.player_identity_merge import plan_player_identity_merge


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Read-only preflight for all candidate canonical player merges."
    )
    parser.add_argument(
        "--candidate-file",
        default="reports/player-identity-merge-candidates.json",
    )
    args = parser.parse_args()
    candidate_path = Path(args.candidate_file)
    if not candidate_path.is_absolute():
        candidate_path = ROOT / candidate_path
    source = json.loads(candidate_path.read_text(encoding="utf-8"))

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL or DATABASE_URL")

    results = []
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.transaction():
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
                        "db/migrations/20261206_player_identity_merge_guard.sql "
                        "before running merge preflight."
                    )
                for candidate in source.get("candidates", []):
                    try:
                        plan = plan_player_identity_merge(
                            cur,
                            candidate["survivor_player_id"],
                            candidate["duplicate_player_id"],
                        )
                        results.append({
                            "archive_player_id": candidate["archive_player_id"],
                            "candidate_names": [
                                candidate["survivor_name"], candidate["duplicate_name"]
                            ],
                            "preflight": plan,
                        })
                    except ValueError as exc:
                        results.append({
                            "archive_player_id": candidate.get("archive_player_id"),
                            "candidate_names": [
                                candidate.get("survivor_name"),
                                candidate.get("duplicate_name"),
                            ],
                            "status": "blocked",
                            "reason": str(exc),
                        })

    print(json.dumps({
        "mode": "read_only_merge_preflight",
        "source": source.get("source"),
        "database_mutations": False,
        "results": results,
    }, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
