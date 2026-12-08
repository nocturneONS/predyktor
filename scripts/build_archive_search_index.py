#!/usr/bin/env python3
"""Build a compact, deduplicated search index from historical tennis CSVs.

The index contains player identities and a few match examples only. It never
copies full match rows or imports archive data into NeonDB.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
FOLDERS = ("ATP", "Challanger", "WTA", "Qualify")
REQUIRED = {"winner_name", "loser_name", "winner_id", "loser_id"}
EXAMPLE_FIELDS = ("tourney_date", "tourney_name", "score", "round", "surface")


def normalize(value: Any) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def build_index(root: Path = ROOT, folders: tuple[str, ...] = FOLDERS) -> dict:
    players: dict[tuple[str, str], dict] = {}
    files: list[dict] = []
    errors: list[str] = []
    total_rows = 0
    skipped_without_id = 0

    for folder in folders:
        directory = root / "archiwum" / folder
        if not directory.is_dir():
            errors.append(f"missing directory: archiwum/{folder}")
            continue
        paths = sorted(directory.glob("*.csv"))
        if not paths:
            errors.append(f"no CSV files: archiwum/{folder}")
            continue

        tour = "WTA" if folder == "WTA" else "ATP"
        for path in paths:
            relative = path.relative_to(root).as_posix()
            try:
                raw = path.read_bytes()
                checksum = hashlib.sha256(raw).hexdigest()
                text = raw.decode("utf-8-sig")
                reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
                headers = reader.fieldnames or []
                if len(headers) != len(set(headers)):
                    raise ValueError("duplicate CSV headers")
                missing = sorted(REQUIRED - set(headers))
                if missing:
                    raise ValueError("missing columns: " + ", ".join(missing))

                row_count = 0
                for row in reader:
                    row_count += 1
                    if None in row:
                        raise ValueError(f"malformed row at line {reader.line_num}")
                    for side in ("winner", "loser"):
                        name = str(row.get(f"{side}_name") or "").strip()
                        archive_id = str(row.get(f"{side}_id") or "").strip()
                        if not name or not archive_id:
                            skipped_without_id += 1
                            continue
                        key = (tour, archive_id)
                        item = players.setdefault(key, {
                            "tour": tour,
                            "archive_player_id": archive_id,
                            "names": set(),
                            "normalized_names": set(),
                            "seasons": set(),
                            "sources": set(),
                            "occurrences": 0,
                            "examples": [],
                        })
                        item["names"].add(name)
                        item["normalized_names"].add(normalize(name))
                        item["seasons"].add(path.stem)
                        item["sources"].add(folder)
                        item["occurrences"] += 1
                        if len(item["examples"]) < 5:
                            example = {
                                "season": path.stem,
                                "source": folder,
                                "source_file": relative,
                                "row_number": reader.line_num,
                                "side": side,
                                "opponent": str(row.get("loser_name" if side == "winner" else "winner_name") or "").strip(),
                            }
                            for field in EXAMPLE_FIELDS:
                                value = str(row.get(field) or "").strip()
                                if value:
                                    example[field] = value
                            item["examples"].append(example)
                total_rows += row_count
                files.append({
                    "path": relative,
                    "source": folder,
                    "tour": tour,
                    "season": path.stem,
                    "rows": row_count,
                    "bytes": len(raw),
                    "sha256": checksum,
                })
            except (OSError, UnicodeError, csv.Error, ValueError) as exc:
                errors.append(f"{relative}: {exc}")

    serialized = []
    for item in players.values():
        serialized.append({
            "tour": item["tour"],
            "archive_player_id": item["archive_player_id"],
            "names": sorted(item["names"]),
            "normalized_names": sorted(item["normalized_names"]),
            "seasons": sorted(item["seasons"]),
            "sources": sorted(item["sources"]),
            "occurrences": item["occurrences"],
            "examples": item["examples"],
        })
    serialized.sort(key=lambda x: (x["tour"], x["normalized_names"][0] if x["normalized_names"] else "", x["archive_player_id"]))
    return {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "complete": not errors,
        "summary": {
            "files_scanned": len(files),
            "files_failed": len(errors),
            "csv_rows": total_rows,
            "unique_player_tour_ids": len(serialized),
            "rows_without_player_id": skipped_without_id,
        },
        "files": files,
        "players": serialized,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    payload = build_index(args.root)
    if not payload["complete"]:
        for error in payload["errors"]:
            print(f"[ERROR] {error}")
        raise SystemExit("Archive search index is incomplete; refusing to publish it")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(payload["summary"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
