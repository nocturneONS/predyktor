from __future__ import annotations

from collections import defaultdict

from scripts.backfill_player_registry import classify_archive_record


def snapshot(players, *, archive_id_to_players=None, aliases=None):
    player_by_id = {p["id"]: p for p in players}
    return {
        "players": players,
        "player_by_id": player_by_id,
        "provider_by_id": defaultdict(set),
        "archive_id_to_players": archive_id_to_players or defaultdict(set),
        "aliases_by_player": aliases or defaultdict(list),
        "active_events": [],
    }


def player(player_id, name, normalized=None, metadata=None):
    return {
        "id": player_id,
        "display_name": name,
        "normalized_name": normalized or name.lower(),
        "metadata": metadata or {},
    }


def test_direct_archive_provider_id_is_authoritative():
    p = player("p1", "Alex Hernandez")
    state = snapshot([p], archive_id_to_players={"100": {"p1"}})
    result = classify_archive_record("100", {"name": "Hernandez Alex"}, state)
    assert result["status"] == "already_linked"
    assert result["method"] == "provider_id"
    assert result["canonical_player_id"] == "p1"


def test_unique_confirmed_alias_links_without_fuzzy_matching():
    p = player("p1", "Alex Hernandez", "alex hernandez")
    aliases = {"p1": [{
        "status": "confirmed",
        "normalized_alias": "hernandez alex",
        "alias_type": "display_name",
    }]}
    result = classify_archive_record("100", {"name": "Hernandez Alex"}, snapshot([p], aliases=aliases))
    assert result["status"] == "would_link"
    assert result["method"] == "confirmed_alias"


def test_ambiguous_confirmed_alias_is_not_auto_linked():
    players = [
        player("p1", "Alex Hernandez", "alex hernandez"),
        player("p2", "Alejandro Hernandez", "alejandro hernandez"),
    ]
    aliases = {
        "p1": [{"status": "confirmed", "normalized_alias": "hernandez alex", "alias_type": "display_name"}],
        "p2": [{"status": "confirmed", "normalized_alias": "hernandez alex", "alias_type": "display_name"}],
    }
    result = classify_archive_record("100", {"name": "Hernandez Alex"}, snapshot(players, aliases=aliases))
    assert result["status"] == "ambiguous"
    assert len(result["candidate_player_ids"]) == 2


def test_full_name_without_existing_identity_would_create():
    result = classify_archive_record("100", {"name": "New Player"},
                                     snapshot([player("p1", "Existing Player")]))
    assert result["status"] == "would_create"


def test_unresolved_initial_name_is_skipped():
    result = classify_archive_record("100", {"name": "A. Smith"},
                                     snapshot([player("p1", "Alex Jones")]))
    assert result["status"] == "unresolved"
    assert result["method"] == "abbreviated_name"


def test_unique_initial_surname_match_is_reported_for_reviewable_link():
    result = classify_archive_record("100", {"name": "A Smith"},
                                     snapshot([player("p1", "Alex Smith", "alex smith")]))
    assert result["status"] == "would_link"
    assert result["method"] == "initial_surname_unique"
