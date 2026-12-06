from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


DISCOVER_DUPLICATES_SQL = """
WITH signed_profiles AS (
    SELECT p.id, p.display_name, p.normalized_name, p.created_at,
           array_to_string(
               ARRAY(
                   SELECT token
                     FROM unnest(string_to_array(p.normalized_name, ' ')) AS t(token)
                    ORDER BY token
               ),
               ' '
           ) AS token_signature
      FROM tennis_players p
     WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
       AND p.normalized_name IS NOT NULL
       AND array_length(string_to_array(trim(p.normalized_name), ' '), 1) >= 2
       AND NOT EXISTS (
           SELECT 1
             FROM unnest(string_to_array(trim(p.normalized_name), ' ')) AS t(token)
            WHERE length(token) < 2
       )
)
SELECT token_signature,
       array_agg(id::text ORDER BY created_at, id) AS player_ids,
       array_agg(display_name ORDER BY created_at, id) AS names,
       count(*) AS profile_count,
       count(DISTINCT normalized_name) AS name_order_variants
  FROM signed_profiles
 GROUP BY token_signature
HAVING count(*) > 1
   AND count(DISTINCT normalized_name) > 1
 ORDER BY token_signature
"""


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Preview or apply the permanent exact-full-name token-set duplicate rule."
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Merge every eligible name-order duplicate group in one transaction. Default is read-only.",
    )
    parser.add_argument(
        "--report-json",
        help="Optional path for a machine-readable report.",
    )
    args = parser.parse_args()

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
                           AS audit_table_ready,
                         to_regprocedure('public.merge_exact_name_player_duplicates(uuid[])') IS NOT NULL
                           AS merge_function_ready"""
                )
                schema = cur.fetchone()
                migration_ready = all(schema.values())
                if args.apply and not migration_ready:
                    raise RuntimeError(
                        "The exact-name merge-guard migration is not fully installed. "
                        "No profiles were changed."
                    )

                cur.execute(DISCOVER_DUPLICATES_SQL)
                groups = [dict(row) for row in cur.fetchall()]
                results = []
                for group in groups:
                    result = {
                        "token_signature": group["token_signature"],
                        "player_ids": group["player_ids"],
                        "names": group["names"],
                        "profile_count": group["profile_count"],
                        "name_order_variants": group["name_order_variants"],
                    }
                    if args.apply:
                        cur.execute(
                            "SELECT public.merge_exact_name_player_duplicates(%s::uuid[]) AS survivor_player_id",
                            (group["player_ids"],),
                        )
                        survivor_id = cur.fetchone()["survivor_player_id"]
                        if survivor_id:
                            result["status"] = "merged"
                            result["survivor_player_id"] = str(survivor_id)
                        else:
                            result["status"] = "blocked"
                            result["reason"] = "exact-name merge preflight blocked by identity or schema conflicts"
                    else:
                        result["status"] = "candidate_group_requires_merge_preflight"
                    results.append(result)

    report = {
        "mode": "apply" if args.apply else "read_only_dry_run",
        "automatic_rule": "exact_full_name_token_set_v1",
        "database_mutations": bool(args.apply),
        "merge_guard_migration_ready": migration_ready,
        "groups_found": len(results),
        "profiles_in_candidate_groups": sum(item["profile_count"] for item in results),
        "results": results,
    }
    rendered = json.dumps(report, ensure_ascii=False, indent=2, default=str)
    if args.report_json:
        report_path = Path(args.report_json)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
