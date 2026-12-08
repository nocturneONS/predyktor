import csv

from scripts.build_archive_search_index import build_index


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[
            "winner_id", "winner_name", "loser_id", "loser_name",
            "tourney_date", "tourney_name", "score", "round", "surface",
        ])
        writer.writeheader()
        writer.writerows(rows)


def test_index_deduplicates_player_and_keeps_source_provenance(tmp_path):
    row = {
        "winner_id": "M0K4", "winner_name": "Elmer Moller",
        "loser_id": "W001", "loser_name": "Olle Wallin",
        "tourney_date": "20240101", "tourney_name": "Copenhagen Challenger",
        "score": "6-4 6-4", "round": "F", "surface": "Hard",
    }
    write_csv(tmp_path / "archiwum" / "ATP" / "2024.csv", [row])
    write_csv(tmp_path / "archiwum" / "Challanger" / "2025.csv", [row])

    index = build_index(tmp_path, folders=("ATP", "Challanger"))

    assert index["complete"] is True
    assert index["summary"]["unique_player_tour_ids"] == 2
    # The same provider ID in ATP and Challenger source folders is one ATP identity.
    elmer = next(p for p in index["players"] if p["archive_player_id"] == "M0K4")
    assert elmer["tour"] == "ATP"
    assert elmer["names"] == ["Elmer Moller"]
    assert elmer["seasons"] == ["2024", "2025"]
    assert elmer["sources"] == ["ATP", "Challanger"]
    assert elmer["occurrences"] == 2
    assert elmer["examples"][0]["opponent"] == "Olle Wallin"
    assert "matches" not in elmer


def test_index_keeps_wta_separate_from_atp(tmp_path):
    row = {
        "winner_id": "SAME", "winner_name": "Alex Smith",
        "loser_id": "OTHER", "loser_name": "Other Player",
    }
    write_csv(tmp_path / "archiwum" / "ATP" / "2024.csv", [row])
    write_csv(tmp_path / "archiwum" / "WTA" / "2024.csv", [row])

    index = build_index(tmp_path, folders=("ATP", "WTA"))
    matches = [p for p in index["players"] if p["archive_player_id"] == "SAME"]
    assert {p["tour"] for p in matches} == {"ATP", "WTA"}


def test_missing_archive_folder_marks_index_incomplete(tmp_path):
    write_csv(tmp_path / "archiwum" / "ATP" / "2024.csv", [{
        "winner_id": "A1", "winner_name": "Player One",
        "loser_id": "A2", "loser_name": "Player Two",
    }])
    index = build_index(tmp_path)
    assert index["complete"] is False
    assert index["summary"]["files_failed"] > 0
