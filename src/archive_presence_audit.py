"""Exhaustive, provenance-preserving presence audit for tennis archive CSVs.

A player is declared absent only when every expected archive directory and
every discovered CSV was read and validated successfully.
"""
from __future__ import annotations

import csv
from difflib import SequenceMatcher
import hashlib
import io
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Iterable

ARCHIVE_FOLDERS = ("ATP", "WTA", "Challanger", "Qualify")


def normalize_archive_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def full_token_signature(value: object) -> str | None:
    tokens = normalize_archive_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return None
    return " ".join(sorted(tokens))


def scan_archive_csvs(root: Path, folders: Iterable[str] = ARCHIVE_FOLDERS) -> dict:
    """Scan every CSV, preserving row-level evidence and a completeness manifest."""
    root = Path(root)
    folders = tuple(folders)
    manifest: list[dict] = []
    records: list[dict] = []
    complete = True

    for folder in folders:
        directory = root / "archiwum" / folder
        if not directory.is_dir():
            complete = False
            manifest.append({
                "source": folder, "path": str(directory.relative_to(root)),
                "status": "missing_directory", "rows": 0,
            })
            continue

        files = sorted(directory.glob("*.csv"))
        if not files:
            complete = False
            manifest.append({
                "source": folder, "path": str(directory.relative_to(root)),
                "status": "no_csv_files", "rows": 0,
            })
            continue

        for path in files:
            relative = str(path.relative_to(root))
            try:
                raw = path.read_bytes()
                checksum = hashlib.sha256(raw).hexdigest()
                decoded = raw.decode("utf-8-sig")
                reader = csv.DictReader(io.StringIO(decoded, newline=""), strict=True)
                fieldnames = reader.fieldnames or []
                if len(fieldnames) != len(set(fieldnames)):
                    raise ValueError("duplicate CSV column names")
                headers = set(fieldnames)
                required = {"winner_name", "loser_name", "winner_id", "loser_id"}
                missing = sorted(required - headers)
                if missing:
                    raise ValueError("missing required columns: " + ", ".join(missing))

                row_count = 0
                file_records = 0
                tour = "WTA" if folder == "WTA" else "ATP"
                for row in reader:
                    row_count += 1
                    if None in row:
                        raise ValueError(f"malformed row with extra columns at line {reader.line_num}")
                    for side in ("winner", "loser"):
                        raw_name = row.get(f"{side}_name")
                        if raw_name is None or not str(raw_name).strip():
                            raise ValueError(f"missing {side}_name at line {reader.line_num}")
                        name = str(raw_name).strip()
                        archive_id = str(row.get(f"{side}_id") or "").strip() or None
                        records.append({
                            "archive_identity_key": (
                                f"{folder}:{path.stem}:{archive_id}" if archive_id else None
                            ),
                            "source": folder,
                            "tour": tour,
                            "season": path.stem,
                            "source_file": relative,
                            "row_number": reader.line_num,
                            "side": side,
                            "archive_player_id": archive_id,
                            "raw_name": name,
                            "normalized_name": normalize_archive_name(name),
                            "token_signature": full_token_signature(name),
                        })
                        file_records += 1
                manifest.append({
                    "source": folder, "path": relative, "status": "scanned",
                    "rows": row_count, "records": file_records,
                    "sha256": checksum, "bytes": len(raw),
                })
            except (OSError, UnicodeError, csv.Error, ValueError) as exc:
                complete = False
                manifest.append({
                    "source": folder, "path": relative, "status": "error",
                    "rows": 0, "error": str(exc),
                })

    records_by_tour_name: dict[tuple[str, str], list[dict]] = defaultdict(list)
    records_by_tour_signature: dict[tuple[str, str], list[dict]] = defaultdict(list)
    unique_names_by_tour: dict[str, dict[str, dict]] = defaultdict(dict)
    for record in records:
        records_by_tour_name[(record["tour"], record["normalized_name"])].append(record)
        if record["token_signature"]:
            records_by_tour_signature[(record["tour"], record["token_signature"])].append(record)
        unique_names_by_tour[record["tour"]].setdefault(record["normalized_name"], record)

    return {
        "complete": complete,
        "manifest": manifest,
        "records": records,
        "records_by_tour_name": records_by_tour_name,
        "records_by_tour_signature": records_by_tour_signature,
        "unique_names_by_tour": unique_names_by_tour,
        "summary": {
            "complete": complete,
            "expected_folders": len(tuple(folders)),
            "files_scanned": sum(1 for item in manifest if item["status"] == "scanned"),
            "files_failed": sum(1 for item in manifest if item["status"] != "scanned"),
            "rows_scanned": sum(item.get("rows", 0) for item in manifest),
            "player_occurrences": len(records),
        },
    }


def audit_player_presence(
    scan: dict, names: Iterable[str], tours: Iterable[str] | None = None
) -> dict:
    """Find exact occurrences and fuzzy review candidates; never auto-link fuzzy hits."""
    allowed_tours = set(tours or ())
    names = list(names)
    normalized_names = {normalize_archive_name(name) for name in names if name}
    normalized_names.discard("")
    signatures = {sig for sig in (full_token_signature(name) for name in names) if sig}
    evidence = []
    selected_tours = allowed_tours or set(scan.get("unique_names_by_tour", {}))
    by_name = scan.get("records_by_tour_name", {})
    by_signature = scan.get("records_by_tour_signature", {})
    for tour in selected_tours:
        for name in normalized_names:
            evidence.extend(by_name.get((tour, name), []))
        for signature in signatures:
            evidence.extend(by_signature.get((tour, signature), []))
    # Same row/side/name can match through both predicates; records are unique
    # because the scan stores each occurrence once.
    unique = {}
    for item in evidence:
        key = (item["source_file"], item["row_number"], item["side"], item["archive_player_id"])
        unique[key] = item
    evidence = sorted(unique.values(), key=lambda item: (
        item["source_file"], item["row_number"], item["side"]
    ))
    candidate_matches = []
    target_signatures = {
        " ".join(sorted(normalize_archive_name(name).split()))
        for name in names
        if len(normalize_archive_name(name).split()) >= 2
        and all(len(token) > 1 for token in normalize_archive_name(name).split())
    }
    if not evidence and target_signatures:
        # Fuzzy comparison is strictly a high-recall review aid. It can never
        # produce an automatic identity link or a FOUND_IN_ARCHIVE assertion.
        best_by_name: dict[tuple[str, str], dict] = {}
        for tour in selected_tours:
            unique_archive_names = scan.get("unique_names_by_tour", {}).get(tour, {})
            for archive_name, record in unique_archive_names.items():
                tokens = archive_name.split()
                if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
                    continue
                archive_signature = " ".join(sorted(tokens))
                score = 0.0
                for target in target_signatures:
                    sequence_score = SequenceMatcher(None, target, archive_signature).ratio()
                    target_tokens = set(target.split())
                    archive_tokens = set(tokens)
                    overlap = len(target_tokens & archive_tokens)
                    jaccard = overlap / max(1, len(target_tokens | archive_tokens))
                    containment = overlap / max(1, min(len(target_tokens), len(archive_tokens)))
                    score = max(score, sequence_score, jaccard, containment * 0.82)
                # Low threshold is intentional: fuzzy hits only create manual
                # review candidates. It never grants an identity link.
                if score >= 0.72:
                    key = (tour, archive_name)
                    matched_records = scan.get("records_by_tour_name", {}).get(
                        (tour, archive_name), []
                    )
                    candidate = {
                        "tour": tour,
                        "archive_name": record["raw_name"],
                        "normalized_name": archive_name,
                        "archive_player_ids": sorted({
                            item["archive_player_id"] for item in matched_records
                            if item.get("archive_player_id")
                        }),
                        "archive_identity_keys": sorted({
                            item["archive_identity_key"] for item in matched_records
                            if item.get("archive_identity_key")
                        }),
                        "occurrences": [{
                            "archive_player_id": item["archive_player_id"],
                            "source_file": item["source_file"],
                            "row_number": item["row_number"],
                            "side": item["side"],
                        } for item in matched_records[:10]],
                        "score": round(score, 4),
                    }
                    previous = best_by_name.get(key)
                    if previous is None or candidate["score"] > previous["score"]:
                        best_by_name[key] = candidate
        candidate_matches = sorted(
            best_by_name.values(),
            key=lambda item: (-item["score"], item["tour"], item["archive_name"]),
        )[:10]

    if evidence:
        status = "FOUND_IN_ARCHIVE"
    elif candidate_matches:
        status = "POSSIBLE_ARCHIVE_MATCH"
    elif not scan.get("complete"):
        status = "ARCHIVE_SCAN_INCOMPLETE"
    elif not target_signatures:
        status = "INSUFFICIENT_NAME_SIGNAL"
    else:
        status = "NOT_FOUND_IN_ARCHIVE"
    return {
        "status": status,
        "scan_complete": bool(scan.get("complete")),
        "occurrences": evidence,
        "candidate_matches": candidate_matches,
        "searchable_name_signals": sorted(target_signatures),
        "candidate_archive_ids": sorted({
            item["archive_player_id"]
            for item in evidence
            if item.get("archive_player_id")
        } | {
            archive_id
            for candidate in candidate_matches
            for archive_id in candidate.get("archive_player_ids", [])
        }
        }),
        "candidate_archive_keys": sorted({
            item["archive_identity_key"]
            for item in evidence
            if item.get("archive_identity_key")
        } | {
            archive_key
            for candidate in candidate_matches
            for archive_key in candidate.get("archive_identity_keys", [])
        }
        }),
    }
