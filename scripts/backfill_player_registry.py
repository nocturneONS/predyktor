from __future__ import annotations

import argparse
import csv
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import psycopg
from psycopg.rows import dict_row

from src.player_registry import upsert_player

ARCHIVE_DIRS = ("ATP", "WTA", "Challanger", "Qualify")
LOG = logging.getLogger("predyktor.player_registry.backfill")


def _first(record: dict, *keys: str) -> str | None:
    for key in keys:
        value = str(record.get(key) or "").strip()
        if value:
            return value
    return None


def collect_archive_players() -> dict[str, dict]:
    players: dict[str, dict] = {}
    files_seen = 0
    rows_seen = 0
    for folder in ARCHIVE_DIRS:
        directory = ROOT / "archiwum" / folder
        if not directory.exists():
            continue
        for path in sorted(directory.glob("*.csv")):
            files_seen += 1
            try:
                with path.open(encoding="utf-8-sig", newline="") as handle:
                    for row in csv.DictReader(handle):
                        rows_seen += 1
                        for prefix in ("winner", "loser"):
                            player_id = _first(row, f"{prefix}_id")
                            name = _first(row, f"{prefix}_name")
                            if not player_id or not name:
                                continue
                            item = players.setdefault(player_id, {
                                "name": name, "country_code": None,
                                "handedness": None, "height_cm": None,
                                "sources": set(),
                            })
                            item["sources"].add(folder)
                            item["country_code"] = item["country_code"] or _first(row, f"{prefix}_ioc")
                            hand = _first(row, f"{prefix}_hand")
                            if hand in ("R", "L", "A"):
                                item["handedness"] = item["handedness"] or hand
                            height = _first(row, f"{prefix}_ht")
                            if height and height.isdigit():
                                item["height_cm"] = item["height_cm"] or int(height)
            except (OSError, UnicodeError, csv.Error) as exc:
                LOG.warning("Skipping archive file %s: %s", path, exc)
    LOG.info("Archive scan: files=%d rows=%d unique_players=%d",
             files_seen, rows_seen, len(players))
    return players


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill the central tennis player registry from match archives")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    players = collect_archive_players()
    if args.dry_run:
        print({"unique_players": len(players), "dry_run": True})
        return 0

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    created_or_updated = 0
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.cursor() as cur:
            for index, (source_id, item) in enumerate(players.items(), 1):
                player_id = upsert_player(
                    cur, item["name"], provider="predyktor_archive",
                    provider_player_id=source_id, provider_name=item["name"],
                    metadata={"archive_sources": sorted(item["sources"])},
                )
                if not player_id:
                    continue
                cur.execute(
                    """UPDATE tennis_players SET
                         country_code=COALESCE(country_code,%s),
                         handedness=COALESCE(handedness,%s),
                         height_cm=COALESCE(height_cm,%s),
                         updated_at=now()
                       WHERE id=%s""",
                    (item["country_code"], item["handedness"],
                     item["height_cm"], player_id),
                )
                created_or_updated += 1
                if index % 250 == 0:
                    conn.commit()
                    LOG.info("Backfilled %d/%d archive players", index, len(players))
        conn.commit()
    print({"archive_players": len(players), "registered": created_or_updated})
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
