from __future__ import annotations

import csv

from scripts.build_archive_search_index import build_archive_search_index


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["winner_id", "winner_name", "loser_id", "loser_name"],
        )
        writer.writeheader()
        writer.writerows(rows)


def test_index_deduplicates_names_and_keeps_source_season_provenance(tmp_path):
    folders = ["ATP", "Challanger", "WTA", "Qualify"]
    for folder in folders:
        (tmp_path / "archiwum" / folder).mkdir(parents=True)

    row = {
        "winner_id": "M0K4",
        "winner_name": "Elmer Moller",
        "loser_id": "OTHER",
        "loser_name": "Other Player",
    }
    write_csv(tmp_path / "archiwum" / "ATP" / "2024.csv", [row, row])
    write_csv(tmp_path / "archiwum" / "ATP" / "2025.csv", [row])
    write_csv(tmp_path / "archiwum" / "Challanger" / "2025.csv", [row])
    write_csv(tmp_path / "archiwum" / "WTA" / "2025.csv", [row])
    write_csv(tmp_path / "archiwum" / "Qualify" / "2025.csv", [row])

    index = build_archive_search_index(tmp_path)
    moller = [item for item in index["entries"] if item["name"] == "Elmer Moller"]

    assert len(moller) == 4
    atp = next(item for item in moller if item["source"] == "ATP")
    challenger = next(item for item in moller if item["source"] == "Challanger")
    wta = next(item for item in moller if item["source"] == "WTA")
    quali = next(item for item in moller if item["source"] == "Qualify")

    assert atp["seasons"] == ["2024", "2025"]
    assert atp["occurrences"] == 3
    assert atp["archive_identity_keys"] == ["ATP:2024:M0K4", "ATP:2025:M0K4"]
    assert challenger["tour"] == "ATP"
    assert challenger["archive_identity_keys"] == ["Challanger:2025:M0K4"]
    assert wta["tour"] == "WTA"
    assert quali["tour"] == "ATP"


def test_index_fails_closed_when_archive_source_is_missing(tmp_path):
    for folder in ("ATP", "Challanger", "WTA"):
        write_csv(tmp_path / "archiwum" / folder / "2025.csv", [{
            "winner_id": "A1", "winner_name": "Alex Player",
            "loser_id": "B1", "loser_name": "Other Player",
        }])
    try:
        build_archive_search_index(tmp_path)
    except FileNotFoundError as exc:
        assert "Qualify" in str(exc)
    else:
        raise AssertionError("Missing source directory must fail the index build")
