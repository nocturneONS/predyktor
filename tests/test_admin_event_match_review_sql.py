from pathlib import Path


MIGRATION = Path("migrations/20261208_admin_event_match_review.sql").read_text()
API = Path("workers/user-api/index.ts").read_text()


def test_manual_approval_requires_archive_backed_players_and_exact_names():
    assert "public.tennis_player_has_archive_identity(p.id)" in MIGRATION
    assert "observed_names_do_not_match_selected_players" in MIGRATION
    assert "a.status='confirmed' AND a.alias_type='display_name'" in MIGRATION
    assert "a.provider='predyktor_archive' OR a.provider LIKE 'predyktor_archive:%'" in MIGRATION


def test_manual_approval_accepts_only_same_pair_in_either_provider_orientation():
    guard_start = MIGRATION.index("  SELECT\n    (", MIGRATION.index("v_direct_name_match boolean"))
    guard_end = MIGRATION.index("INTO v_direct_name_match", guard_start)
    guard = MIGRATION[guard_start:guard_end]
    assert "p.id=p_player_a_id AND p.normalized_name=p_normalized_player_a_name" in guard
    assert "p.id=p_player_b_id AND p.normalized_name=p_normalized_player_b_name" in guard
    assert "p.id=p_player_a_id AND p.normalized_name=p_normalized_player_b_name" in guard
    assert "p.id=p_player_b_id AND p.normalized_name=p_normalized_player_a_name" in guard
    assert " OR " in guard


def test_admin_api_passes_observed_fixture_names_to_database_guard():
    assert "normalizePlayerIdentityName(nameA)" in API
    assert "normalizePlayerIdentityName(nameB)" in API
    assert "${normalizedA}" in API
    assert "${normalizedB}" in API


def test_migration_has_no_dangling_or_duplicated_archive_name_helper():
    assert "tennis_player_has_archive_name" not in MIGRATION
    assert MIGRATION.count("CREATE OR REPLACE FUNCTION public.admin_resolve_event_match_review(") == 1



def test_reverse_orientation_maps_provider_names_to_the_correct_selected_players():
    assert "v_observed_a_player_id := p_player_b_id" in MIGRATION
    assert "v_observed_b_player_id := p_player_a_id" in MIGRATION
    assert "a.player_id<>v_observed_a_player_id" in MIGRATION
    assert "a.player_id<>v_observed_b_player_id" in MIGRATION
    assert "(v_observed_a_player_id,v_name_a,p_normalized_player_a_name)" in MIGRATION
    assert "(v_observed_b_player_id,v_name_b,p_normalized_player_b_name)" in MIGRATION
    assert "'participant_a_player_id',v_observed_a_player_id" in MIGRATION
    assert "'participant_b_player_id',v_observed_b_player_id" in MIGRATION



def test_candidate_event_id_does_not_bypass_tournament_compatibility():
    assert "OR v_review.candidate_event_ids @> to_jsonb(ARRAY[e.id::text])" in MIGRATION
    assert "AND (\n      v_tournament IS NULL" in MIGRATION
    assert "canonical_event_pair_not_unique_for_date_and_tournament" in MIGRATION
