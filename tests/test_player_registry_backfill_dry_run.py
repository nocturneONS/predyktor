from __future__ import annotations

from collections import defaultdict
import json

from scripts.backfill_player_registry import (
    archive_manifest_fingerprint,
    build_active_event_coverage_report,
    classify_archive_record,
)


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
    state = snapshot([p], archive_id_to_players={("predyktor_archive:ATP", "100"): {"p1"}})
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


def test_initial_alias_is_candidate_only_and_never_auto_linked():
    p = player("p1", "Alex Smith", "alex smith")
    aliases = {"p1": [{
        "status": "confirmed",
        "normalized_alias": "a smith",
        "alias_type": "display_name",
    }]}
    result = classify_archive_record(
        "100", {"name": "A Smith"}, snapshot([p], aliases=aliases)
    )
    assert result["status"] == "ambiguous"
    assert result["candidate_player_ids"] == ["p1"]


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
    assert result["status"] == "ambiguous"
    assert result["method"] == "candidate_collision"
    assert result["candidate_player_ids"] == ["p1"]




def test_archive_ids_are_scoped_by_tour_and_legacy_ids_require_full_name_confirmation():
    p_atp = player("p-atp", "Alex Smith", "alex smith")
    p_wta = player("p-wta", "Alex Jones", "alex jones")
    state = snapshot(
        [p_atp, p_wta],
        archive_id_to_players={
            ("predyktor_archive:ATP", "SHARED-7"): {"p-atp"},
            ("predyktor_archive:WTA", "SHARED-7"): {"p-wta"},
            ("predyktor_archive", "LEGACY-7"): {"p-wta"},
        },
    )
    atp = classify_archive_record(
        "SHARED-7",
        {"name": "Smith Alex", "tour": "ATP", "archive_player_id": "SHARED-7"},
        state,
    )
    legacy_wrong_tour = classify_archive_record(
        "LEGACY-7",
        {"name": "Smith Alex", "tour": "ATP", "archive_player_id": "LEGACY-7"},
        state,
    )
    assert atp["canonical_player_id"] == "p-atp"
    assert legacy_wrong_tour["status"] == "would_link"
    assert legacy_wrong_tour["method"] == "token_set_exact"
    assert legacy_wrong_tour["canonical_player_id"] == "p-atp"


def active_snapshot(players, *, aliases=None, provider_by_id=None, archive_id_to_players=None):
    player_by_id = {p["id"]: p for p in players}
    return {
        "players": players,
        "player_by_id": player_by_id,
        "provider_by_id": provider_by_id or defaultdict(set),
        "archive_id_to_players": archive_id_to_players or defaultdict(set),
        "aliases_by_player": aliases or defaultdict(list),
        "active_events": [{
            "event_id": "event-1",
            "scheduled_at": "2026-12-07T10:00:00+00:00",
            "tournament_name": "Test Challenger",
            "competition_label": "CHALLENGER",
            "player_a_id": players[0]["id"],
            "player_b_id": players[1]["id"] if len(players) > 1 else None,
            "player_a": players[0]["display_name"],
            "player_b": players[1]["display_name"] if len(players) > 1 else None,
        }],
    }


def test_active_coverage_scopes_identical_archive_ids_by_tour():
    atp = player("p-atp", "Alex Smith", "alex smith")
    wta = player("p-wta", "Jamie Jones", "jamie jones")
    state = {
        "players": [atp, wta],
        "player_by_id": {"p-atp": atp, "p-wta": wta},
        "provider_by_id": {
            "p-atp": {("predyktor_archive:ATP", "SHARED-1")},
            "p-wta": {("predyktor_archive:WTA", "SHARED-1")},
        },
        "archive_id_to_players": {
            ("predyktor_archive:ATP", "SHARED-1"): {"p-atp"},
            ("predyktor_archive:WTA", "SHARED-1"): {"p-wta"},
        },
        "aliases_by_player": defaultdict(list),
        "active_events": [
            {
                "event_id": "atp-event", "scheduled_at": "2026-12-07T10:00:00+00:00",
                "tournament_name": "ATP Tour", "competition_label": "ATP",
                "player_a_id": "p-atp", "player_b_id": None,
                "player_a": "Alex Smith", "player_b": None,
            },
            {
                "event_id": "wta-event", "scheduled_at": "2026-12-07T11:00:00+00:00",
                "tournament_name": "WTA Tour", "competition_label": "WTA",
                "player_a_id": "p-wta", "player_b_id": None,
                "player_a": "Jamie Jones", "player_b": None,
            },
        ],
    }
    report = build_active_event_coverage_report(
        state,
        {
            "ATP": {"alex smith": {"SHARED-1"}},
            "WTA": {"jamie jones": {"SHARED-1"}},
        },
    )
    by_id = {row["player_id"]: row for row in report["players"]}
    assert by_id["p-atp"]["status"] == "resolved"
    assert by_id["p-wta"]["status"] == "resolved"


def test_merge_candidate_evidence_report_never_auto_approves(tmp_path):
    from scripts.backfill_player_registry import build_merge_candidate_evidence_report

    candidate_file = tmp_path / "candidates.json"
    candidate_file.write_text(json.dumps({
        "source": {"workflow_run_id": 1},
        "candidates": [{
            "archive_player_id": "S0RI",
            "archive_tour": "ATP",
            "survivor_player_id": "p1",
            "survivor_name": "Karan Singh",
            "duplicate_player_id": "p2",
            "duplicate_name": "Singh Karan",
        }],
    }))
    p1 = player("p1", "Karan Singh", "karan singh")
    p2 = player("p2", "Singh Karan", "singh karan")
    p1["metadata"] = {"source": "superbet"}
    p2["metadata"] = {"source": "efortuna"}
    report = build_merge_candidate_evidence_report({
        "player_by_id": {"p1": p1, "p2": p2},
        "provider_by_id": {"p1": {("predyktor_archive:ATP", "S0RI")}, "p2": set()},
        "aliases_by_player": defaultdict(list),
        "active_events": [{
            "event_id": "event-survivor",
            "scheduled_at": "2026-12-07T05:30:00+00:00",
            "tournament_name": "ATP Challenger Nonthaburi",
            "competition_label": "ATP Challenger",
            "player_a_id": "p1",
            "player_b_id": "p3",
            "player_a": "Karan Singh",
            "player_b": "Moerani Bouzige",
        }, {
            "event_id": "event-duplicate",
            "scheduled_at": "2026-12-07T05:30:00+00:00",
            "tournament_name": "Nonthaburi 3",
            "competition_label": "ATP Challenger",
            "player_a_id": "p2",
            "player_b_id": "p3",
            "player_a": "Singh Karan",
            "player_b": "Moerani Bouzige",
        }],
    }, candidate_file)

    item = report["candidates"][0]
    assert item["review_status"] == "needs_independent_evidence"
    assert item["automatic_merge_allowed"] is False
    assert item["survivor_profile"]["provider_ids"] == ["predyktor_archive:ATP:S0RI"]
    assert item["duplicate_profile"]["upcoming_events"][0]["opponent"] == "Moerani Bouzige"
    assert item["cross_provider_event_correlation_count"] == 1
    assert item["cross_provider_event_correlations"][0]["shared_opponent_player_id"] == "p3"
    assert item["manual_review_recommendation"].startswith("Verify official player profile")
    assert item["missing_biographical_fields"] == [
        "birth_date", "country_code", "handedness", "height_cm"
    ]


def test_merge_candidate_evidence_report_blocks_biographical_conflicts(tmp_path):
    from scripts.backfill_player_registry import build_merge_candidate_evidence_report

    candidate_file = tmp_path / "candidates.json"
    candidate_file.write_text(json.dumps({
        "candidates": [{
            "survivor_player_id": "p1",
            "survivor_name": "Karan Singh",
            "duplicate_player_id": "p2",
            "duplicate_name": "Singh Karan",
        }],
    }))
    p1 = player("p1", "Karan Singh", "karan singh")
    p2 = player("p2", "Singh Karan", "singh karan")
    p1["birth_date"] = "2003-06-30"
    p2["birth_date"] = "1998-01-01"
    report = build_merge_candidate_evidence_report({
        "player_by_id": {"p1": p1, "p2": p2},
        "provider_by_id": defaultdict(set),
        "aliases_by_player": defaultdict(list),
        "active_events": [],
    }, candidate_file)

    item = report["candidates"][0]
    assert item["review_status"] == "blocked_biographical_conflict"
    assert item["conflicting_biographical_fields"]["birth_date"] == {
        "survivor": "2003-06-30", "duplicate": "1998-01-01"
    }


def test_active_coverage_resolves_exact_full_token_order_variant():
    p = player("p1", "Singh Karan", "singh karan")
    # No exact source-order alias is supplied: this exercises the strict
    # full-token permutation path rather than exact alias lookup.
    report = build_active_event_coverage_report(
        active_snapshot([p]),
        {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}},
    )
    assert report["players"][0]["status"] == "resolved"
    assert report["players"][0]["method"] == "exact_token_order_alias"
    assert report["players"][0]["candidate_archive_ids"] == ["S0RI"]


def test_active_coverage_blocks_archive_id_owned_by_another_profile():
    p1 = player("p1", "Singh Karan", "singh karan")
    p2 = player("p2", "Karan Singh", "karan singh")
    aliases = {"p1": [{
        "status": "confirmed",
        "confidence": 0.95,
        "normalized_alias": "karan singh",
        "alias_type": "display_name",
    }]}
    state = active_snapshot(
        [p1, p2],
        aliases=aliases,
        provider_by_id={"p2": {("predyktor_archive:ATP", "S0RI")}},
        archive_id_to_players={("predyktor_archive:ATP", "S0RI"): {"p2"}},
    )
    report = build_active_event_coverage_report(
        state, {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}}
    )
    assert report["players"][0]["status"] == "identity_conflict"
    assert report["players"][0]["method"] == "duplicate_canonical_profile_exact_token_order"
    candidate = report["players"][0]["candidate_canonical_profiles"][0]
    assert {
        key: candidate[key]
        for key in ("archive_player_id", "canonical_player_id", "canonical_name", "match_rule")
    } == {
        "archive_player_id": "S0RI",
        "canonical_player_id": "p2",
        "canonical_name": "Karan Singh",
        "match_rule": "exact_full_token_set",
    }
    assert candidate["active_profile_evidence"]["player_id"] == "p1"
    assert candidate["canonical_profile_evidence"]["player_id"] == "p2"
    assert candidate["canonical_profile_evidence"]["provider_ids"] == [
        "predyktor_archive:ATP:S0RI"
    ]


def test_active_coverage_does_not_match_initials_by_token_signature():
    p = player("p1", "K Singh", "k singh")
    report = build_active_event_coverage_report(
        active_snapshot([p]), {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}}
    )
    assert report["players"][0]["status"] == "missing_archive_mapping"


def test_active_coverage_rejects_competing_alias_claims():
    p1 = player("p1", "Singh Karan", "singh karan")
    p2 = player("p2", "Karan Singh", "karan singh")
    aliases = {
        "p1": [{"status": "confirmed", "confidence": 0.95,
                "normalized_alias": "karan singh", "alias_type": "display_name"}],
        "p2": [{"status": "confirmed", "confidence": 0.95,
                "normalized_alias": "singh karan", "alias_type": "display_name"}],
    }
    report = build_active_event_coverage_report(
        active_snapshot([p1, p2], aliases=aliases),
        {"ATP": {"karan singh": {"S0RI"}}, "WTA": {}},
    )
    assert {p["status"] for p in report["players"]} == {"ambiguous"}
    assert {p["method"] for p in report["players"]} == {"duplicate_canonical_profile_exact_token_order"}
    for result in report["players"]:
        assert result["candidate_canonical_profiles"][0]["match_rule"] == "exact_full_token_set"



def test_archive_manifest_fingerprint_is_stable_and_sensitive_to_identity_changes():
    base = {
        "ATP:100": {
            "tour": "ATP",
            "archive_player_id": "100",
            "name": "Alex Smith",
            "country_code": "USA",
            "handedness": "R",
            "height_cm": 185,
            "sources": {"ATP"},
            "normalized_names": {"alex smith"},
        }
    }
    assert archive_manifest_fingerprint(base) == archive_manifest_fingerprint(base)
    changed = {
        "ATP:100": {
            **base["ATP:100"],
            "name": "Alexander Smith",
        }
    }
    assert archive_manifest_fingerprint(base) != archive_manifest_fingerprint(changed)


def test_archive_height_is_filtered_to_plausible_range():
    # Keep this helper behavior aligned with collect_archive_players: archive
    # height values outside 120..230 cm must be ignored, not written to Neon.
    def parse_height(value):
        if value and value.isdigit():
            height_cm = int(value)
            if 120 <= height_cm <= 230:
                return height_cm
        return None

    assert parse_height("185") == 185
    assert parse_height("0") is None
    assert parse_height("999") is None
    assert parse_height("abc") is None
