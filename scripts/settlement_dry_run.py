"""Read-only dry run: compare current production predictions with official results."""
import os
from collections import defaultdict
from datetime import date

import psycopg
from psycopg.rows import dict_row

from src.settlement import (
    completed_score,
    fetch_atp_results,
    fetch_wta_results,
    find_match_candidates,
)


QUERY = """
SELECT id,tour,competition_level,tourney_name,kickoff_utc,player_a,player_b,
       best_of,model_favorite_side,market_favorite_side
FROM predictions
WHERE status IN ('pending','unresolved')
  AND kickoff_utc < now() - interval '6 hours'
  AND kickoff_utc >= now() - interval '14 days'
ORDER BY kickoff_utc
"""


def main() -> int:
    database_url = os.environ.get("NEON_DATABASE_URL")
    if not database_url:
        print("DRY RUN SKIPPED: NEON_DATABASE_URL is not configured")
        return 2

    # The transaction is explicitly read-only; this script never updates predictions.
    with psycopg.connect(database_url, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION READ ONLY")
            cur.execute(QUERY)
            predictions = cur.fetchall()

    print(f"Production predictions eligible for check: {len(predictions)}")
    if not predictions:
        return 0

    by_tour = defaultdict(list)
    for row in predictions:
        by_tour[row["tour"]].append(row)

    source_results = {}
    source_errors = {}
    for tour, rows in by_tour.items():
        try:
            if tour == "WTA":
                dates = [row["kickoff_utc"].date() for row in rows]
                source_results[tour] = fetch_wta_results(min(dates), max(dates))
            else:
                source_results[tour] = fetch_atp_results(rows, tour)
            print(f"{tour} official singles parsed: {len(source_results[tour])}")
        except Exception as exc:
            source_errors[tour] = str(exc)
            print(f"{tour} SOURCE ERROR: {exc}")

    totals = defaultdict(int)
    examples = []
    for row in predictions:
        tour = row["tour"]
        if tour in source_errors:
            totals[(tour, "source_error")] += 1
            continue
        candidates = find_match_candidates(row, source_results.get(tour, []))
        if not candidates:
            category = "not_found"
        elif len(candidates) > 1:
            category = "ambiguous"
        else:
            result = candidates[0]
            if result["result_type"] in ("walkover", "retirement"):
                category = result["result_type"]
            elif result["result_type"] != "regular":
                category = "interrupted"
            else:
                score = (
                    (result.get("set_score_a"), result.get("set_score_b"))
                    if result.get("set_score_a") is not None and result.get("set_score_b") is not None
                    else None
                )
                category = (
                    "settleable"
                    if result.get("winner_side") in ("A", "B")
                    and completed_score(score, int(row.get("best_of") or 3))
                    else "incomplete_score"
                )
                if len(examples) < 15:
                    examples.append(
                        f"#{row['id']} {tour} {row['tourney_name']}: "
                        f"{row['player_a']} - {row['player_b']} => "
                        f"{result.get('score_raw')} [{category}]"
                    )
        totals[(tour, category)] += 1

    print("DRY-RUN SUMMARY (no database writes):")
    for (tour, category), count in sorted(totals.items()):
        print(f"  {tour} / {category}: {count}")
    if examples:
        print("Unique candidate examples:")
        for example in examples:
            print(f"  {example}")
    if source_errors:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
