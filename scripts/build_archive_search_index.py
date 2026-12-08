#!/usr/bin/env python3
"""Build a compact, deduplicated search index from private tennis archive CSVs.

The index contains player names, source IDs, provenance and occurrence counts only.
It never copies match rows and is published as a static JSON asset for admin search.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from src.archive_presence_audit import normalize_archive_name

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE_FOLDERS = {
    "ATP": "ATP",
    "Challanger": "ATP",
    "WTA": "WTA",
    "Qualify": "ATP",
}
REQUIRED_COLUMNS = {"winner_name", "loser_name", "winner_id", "loser_id"}


def build_archive_search_index(root: Path = ROOT) -> dict:
    root = Path(root)
    grouped: dict[tuple[str, str, str], dict] = {}
    manifest = []
    total_rows = 0

    for folder, tour in ARCHIVE_FOLDERS.items():
        directory = root / "archiwum" / folder
        if not directory.is_dir():
            raise FileNotFoundError(f"Missing archive directory: {directory}")
        files = sorted(directory.glob("*.csv"))
        if not files:
            raise ValueError(f"No CSV files in archive directory: {directory}")

        for path in files:
            raw = path.read_bytes()
            checksum = hashlib.sha256(raw).hexdigest()
            with path.open("r", encoding="utf-8-sig", newline="") as handle:
                reader = csv.DictReader(handle, strict=True)
                headers = set(reader.fieldnames or [])
                missing = sorted(REQUIRED_COLUMNS - headers)
                if missing:
                    raise ValueError(f"{path}: missing columns {', '.join(missing)}")
                row_count = 0
                for row in reader:
                    row_count += 1
                    if None in row:
                        raise ValueError(f"{path}: malformed CSV row {reader.line_num}")
                    for side in ("winner", "loser"):
                        name = str(row.get(f"{side}_name") or "").strip()
                        if not name:
                            raise ValueError(f"{path}: empty {side}_name at line {reader.line_num}")
                        normalized = normalize_archive_name(name)
                        if not normalized:
                            continue
                        archive_id = str(row.get(f"{side}_id") or "").strip()
                        # Keep distinct source IDs and spellings separate. The season
                        # remains explicit provenance; IDs are never silently merged.
                        key = (folder, archive_id, normalized)
                        entry = grouped.get(key)
                        if entry is None:
                            entry = {
                                "source": folder,
                                "tour": tour,
                                "archive_player_id": archive_id or None,
                                "name": name,
                                "normalized_name": normalized,
                                "seasons": set(),
                                "archive_identity_keys": set(),
                                "occurrences": 0,
                            }
                            grouped[key] = entry
                        entry["seasons"].add(path.stem)
                        if archive_id:
                            entry["archive_identity_keys"].add(f"{folder}:{path.stem}:{archive_id}")
                        entry["occurrences"] += 1
                total_rows += row_count
                manifest.append({
                    "source": folder,
                    "file": str(path.relative_to(root)),
                    "season": path.stem,
                    "rows": row_count,
                    "bytes": len(raw),
                    "sha256": checksum,
                })

    entries = []
    for entry in grouped.values():
        entries.append({
            **{key: value for key, value in entry.items() if key not in {"seasons", "archive_identity_keys"}},
            "seasons": sorted(entry["seasons"]),
            "archive_identity_keys": sorted(entry["archive_identity_keys"]),
        })
    entries.sort(key=lambda item: (
        item["normalized_name"], item["tour"], item["source"],
        item["archive_player_id"] or "",
    ))
    return {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "entries": len(entries),
            "files": len(manifest),
            "match_rows_scanned": total_rows,
            "unique_named_source_identities": len(entries),
        },
        "manifest": manifest,
        "entries": entries,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    index = build_archive_search_index(args.root)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    size = args.output.stat().st_size
    print(
        f"Archive search index: {index['summary']['entries']} entries, "
        f"{index['summary']['files']} files, {size:,} bytes"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
