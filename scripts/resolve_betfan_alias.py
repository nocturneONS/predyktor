from __future__ import annotations

import argparse
import csv
import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


def canonical_name_from_registry(cur, player_id: str) -> str | None:
    """Resolve an active canonical profile name without depending on predictions."""
    cur.execute(
        """SELECT display_name AS canonical_name
           FROM tennis_players
           WHERE id::text=%s AND merged_into_player_id IS NULL
           ORDER BY display_name
           LIMIT 1""",
        (player_id,),
    )
    player = cur.fetchone()
    return player["canonical_name"] if player else None


def main() -> int:
    parser = argparse.ArgumentParser(description="Confirm or reject a pending BETFAN player alias.")
    parser.add_argument("--review-id", type=int, required=True)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--player-id", help="Canonical PREDYKTOR player ID to confirm")
    choice.add_argument("--reject", action="store_true", help="Reject this alias")
    args = parser.parse_args()
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")

    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM betfan_alias_review WHERE id=%s AND status='pending' FOR UPDATE",
                        (args.review_id,))
            review = cur.fetchone()
            if not review:
                raise RuntimeError(f"Pending alias review {args.review_id} not found")
            if args.reject:
                cur.execute("UPDATE betfan_alias_review SET status='rejected',updated_at=now() WHERE id=%s",
                            (args.review_id,))
            else:
                candidates = [str(x) for x in (review["candidate_player_ids"] or [])]
                if candidates and args.player_id not in candidates:
                    raise RuntimeError(f"Player ID {args.player_id} is not one of the review candidates: {candidates}")
                canonical_name = None
                root = Path(__file__).resolve().parents[1]
                for folder in ("ATP", "Challanger", "Qualify", "WTA"):
                    for path in sorted((root / "archiwum" / folder).glob("*.csv")):
                        try:
                            with path.open(encoding="utf-8-sig", newline="") as handle:
                                for record in csv.DictReader(handle):
                                    for id_key, name_key in (("winner_id", "winner_name"), ("loser_id", "loser_name")):
                                        if str(record.get(id_key) or "").strip() == args.player_id:
                                            canonical_name = str(record.get(name_key) or "").strip()
                                            break
                                    if canonical_name:
                                        break
                        except (OSError, UnicodeError, csv.Error):
                            continue
                        if canonical_name:
                            break
                    if canonical_name:
                        break
                if not canonical_name:
                    canonical_name = canonical_name_from_registry(cur, args.player_id)
                if not canonical_name:
                    raise RuntimeError(f"Player ID {args.player_id} is not present in player archives or the active canonical player registry")
                cur.execute(
                    """INSERT INTO betfan_player_aliases(alias_norm,alias_display,player_id,
                           canonical_name,source,status,confidence)
                       VALUES (%s,%s,%s,%s,'manual_review','confirmed',1.0)
                       ON CONFLICT(alias_norm) DO UPDATE SET alias_display=EXCLUDED.alias_display,
                           player_id=EXCLUDED.player_id,canonical_name=EXCLUDED.canonical_name,
                           source='manual_review',status='confirmed',confidence=1.0,updated_at=now()""",
                    (review["alias_norm"], review["alias_display"], args.player_id, canonical_name),
                )
                cur.execute("UPDATE betfan_alias_review SET status='confirmed',updated_at=now() WHERE id=%s",
                            (args.review_id,))
        conn.commit()
    print(f"Alias review {args.review_id}: {'rejected' if args.reject else 'confirmed'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
