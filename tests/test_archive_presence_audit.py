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


def test_name_presence_without_archive_id_is_found_but_unmatched(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "",
        "winner_name": "Known Player",
        "loser_id": "L001",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))
    result = audit_player_presence(scan, ["Known Player"], {"ATP"})

    assert scan["complete"] is True
    assert result["status"] == "FOUND_IN_ARCHIVE"
    assert result["candidate_archive_ids"] == []
    assert result["occurrences"][0]["raw_name"] == "Known Player"
    assert result["occurrences"][0]["archive_player_id"] is None


def test_missing_player_name_makes_archive_scan_incomplete(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "A100",
        "winner_name": "",
        "loser_id": "L001",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))
    result = audit_player_presence(scan, ["Never Seen Player"], {"ATP"})

    assert scan["complete"] is False
    assert result["status"] == "ARCHIVE_SCAN_INCOMPLETE"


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



def test_active_coverage_distinguishes_matched_unmatched_and_not_found(tmp_path):
    from collections import defaultdict

    from scripts.backfill_player_registry import build_active_event_coverage_report

    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "A100",
        "winner_name": "Alex Smith",
        "loser_id": "A200",
        "loser_name": "Smith Alex",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))

    players = [
        {"id": "p1", "display_name": "Alex Smith", "normalized_name": "alex smith", "metadata": {}},
        {"id": "p2", "display_name": "Unmapped Alias", "normalized_name": "unmapped alias", "metadata": {}},
        {"id": "p3", "display_name": "Never Seen Player", "normalized_name": "never seen player", "metadata": {}},
    ]
    snapshot = {
        "players": players,
        "player_by_id": {p["id"]: p for p in players},
        "provider_by_id": defaultdict(set),
        "archive_id_to_players": defaultdict(set),
        "aliases_by_player": {
            "p2": [{
                "alias": "Smith Alex",
                "normalized_alias": "smith alex",
                "status": "confirmed",
                "alias_type": "display_name",
                "confidence": 0.50,
            }]
        },
        "active_events": [{
            "event_id": "event-1",
            "scheduled_at": "2026-12-07T10:00:00+00:00",
            "tournament_name": "ATP Challenger Test",
            "competition_label": "Brazylia",
            "player_a_id": "p1",
            "player_b_id": "p2",
            "player_a": "Alex Smith",
            "player_b": "Unmapped Alias",
        }, {
            "event_id": "event-2",
            "scheduled_at": "2026-12-07T11:00:00+00:00",
            "tournament_name": "Test ATP",
            "competition_label": "ATP",
            "player_a_id": "p3",
            "player_b_id": "p1",
            "player_a": "Never Seen Player",
            "player_b": "Alex Smith",
        }],
    }
    report = build_active_event_coverage_report(
        snapshot,
        {"ATP": {"alex smith": {"A100"}, "smith alex": {"A200"}}, "WTA": {}},
        scan,
    )
    by_id = {p["player_id"]: p for p in report["players"]}

    assert by_id["p1"]["status"] == "FOUND_AND_MATCHED"
    assert by_id["p2"]["status"] == "FOUND_BUT_UNMATCHED"
    assert by_id["p2"]["presence_audit"]["occurrences"][0]["archive_player_id"] == "A200"
    assert by_id["p3"]["status"] == "NOT_FOUND_IN_ARCHIVE"
    assert report["summary"]["resolved_active_players"] == 1



def test_fuzzy_name_variant_is_candidate_only_and_never_auto_matched(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "M0K4",
        "winner_name": "Elmer Moller",
        "loser_id": "A001",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))
    result = audit_player_presence(scan, ["Elmer Moeller"], {"ATP"})

    assert result["status"] == "POSSIBLE_ARCHIVE_MATCH"
    assert result["occurrences"] == []
    assert result["candidate_matches"][0]["archive_player_ids"] == ["M0K4"]
    assert result["candidate_matches"][0]["archive_name"] == "Elmer Moller"
    assert result["candidate_matches"][0]["score"] >= 0.72
    assert result["candidate_archive_ids"] == ["M0K4"]



def test_fuzzy_candidates_are_isolated_by_tour(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "ATP-M1",
        "winner_name": "Elmer Moller",
        "loser_id": "ATP-O1",
        "loser_name": "Other Player",
    }])
    write_archive(tmp_path / "archiwum" / "WTA" / "2024.csv", [{
        "winner_id": "WTA-M1",
        "winner_name": "Elmer Moeller",
        "loser_id": "WTA-O1",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP", "WTA"))
    result = audit_player_presence(scan, ["Elmer Moeller"], {"ATP"})

    assert result["status"] == "POSSIBLE_ARCHIVE_MATCH"
    assert result["candidate_archive_ids"] == ["ATP-M1"]
    assert {item["tour"] for item in result["candidate_matches"]} == {"ATP"}


def test_abbreviated_names_cannot_be_declared_absent(tmp_path):
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "S001",
        "winner_name": "Kevin Smith",
        "loser_id": "A001",
        "loser_name": "Other Player",
    }])
    scan = scan_archive_csvs(tmp_path, folders=("ATP",))
    result = audit_player_presence(scan, ["K. Smith"], {"ATP"})

    assert result["status"] == "INSUFFICIENT_NAME_SIGNAL"



def test_archive_ids_keep_source_and_season_namespace(tmp_path):
    row = [{
        "winner_id": "SHARED-1",
        "winner_name": "Alex Smith",
        "loser_id": "OTHER-1",
        "loser_name": "Other Player",
    }]
    write_archive(tmp_path / "archiwum" / "ATP" / "2024.csv", row)
    write_archive(tmp_path / "archiwum" / "Challanger" / "2024.csv", row)
    scan = scan_archive_csvs(tmp_path, folders=("ATP", "Challanger"))
    result = audit_player_presence(scan, ["Alex Smith"], {"ATP"})

    assert result["candidate_archive_ids"] == ["SHARED-1"]
    assert result["candidate_archive_keys"] == [
        "ATP:2024:SHARED-1",
        "Challanger:2024:SHARED-1",
    ]
