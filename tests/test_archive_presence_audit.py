from __future__ import annotations

import csv

from src.archive_presence_audit import audit_player_presence, scan_archive_csvs


def write_archive(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["winner_id", "winner_name", "loser_id", "loser_name"],
        )
        writer.writeheader()
        writer.writerows(rows)


def test_scan_records_csv_provenance_and_exact_token_order(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "S0RI",
        "winner_name": "Karan Singh",
        "loser_id": "L001",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))
    result = audit_player_presence(scan, ["Singh Karan"], {"ATP"})

    assert scan["complete"] is True
    assert result["status"] == "FOUND_IN_ARCHIVE"
    assert result["candidate_archive_ids"] == ["S0RI"]
    evidence = result["occurrences"][0]
    assert evidence["source_file"] == "archiwum/ATP/2024.csv"
    assert evidence["row_number"] == 2
    assert evidence["side"] == "winner"
    assert evidence["raw_name"] == "Karan Singh"


def test_not_found_requires_successful_scan_of_every_expected_folder(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "S0RI",
        "winner_name": "Karan Singh",
        "loser_id": "L001",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP", "WTA"))
    result = audit_player_presence(scan, ["Never Seen Player"], {"ATP"})

    assert scan["complete"] is False
    assert result["status"] == "ARCHIVE_SCAN_INCOMPLETE"
    assert result["occurrences"] == []


def test_corrupt_or_unexpected_csv_prevents_absence_claim(tmp_path):
    path = tmp_path / "archiwum" / "ATP" / "2024.csv"
    path.parent.mkdir(parents=True)
    path.write_text("unexpected,headers\na,b\n", encoding="utf-8")
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))
    result = audit_player_presence(scan, ["Never Seen Player"], {"ATP"})

    assert scan["complete"] is False
    assert result["status"] == "ARCHIVE_SCAN_INCOMPLETE"
    assert scan["manifest"][0]["status"] == "error"


def test_exact_name_match_is_tour_scoped(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "ATP-1",
        "winner_name": "Alex Smith",
        "loser_id": "ATP-2",
        "loser_name": "Other Player",
    }])
    write_archive(tmp_path / "archiwum" / "WTA" / "2024.csv", [{
        "winner_id": "WTA-1",
        "winner_name": "Alex Smith",
        "loser_id": "WTA-2",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP", "WTA"))
    result = audit_player_presence(scan, ["Alex Smith"], {"WTA"})

    assert result["candidate_archive_ids"] == ["WTA-1"]
    assert {row["tour"] for row in result["occurrences"]} == {"WTA"}
