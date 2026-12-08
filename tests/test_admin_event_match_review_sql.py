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



def test_provider_mapping_reassignment_archives_prior_market_graph_and_versions_mapping():
    assert "ADD COLUMN IF NOT EXISTS mapping_version integer NOT NULL DEFAULT 1" in MIGRATION
    assert "CREATE TABLE IF NOT EXISTS public.tennis_event_provider_id_history" in MIGRATION
    assert "'markets',COALESCE((" in MIGRATION
    assert "DELETE FROM public.tennis_event_markets WHERE event_provider_id=v_existing_mapping_id" in MIGRATION
    assert "mapping_version=COALESCE(mapping_version,1)+1" in MIGRATION


def test_reopened_fixture_review_preserves_previous_admin_decision():
    assert "CREATE TABLE IF NOT EXISTS public.admin_event_match_review_history" in MIGRATION
    assert "INSERT INTO public.tennis_event_provider_id_history" in MIGRATION
    assert "source_review_id" in MIGRATION



def test_identity_approval_fails_closed_when_dynamic_candidates_are_not_persisted():
    start = API.index('const identityDecision =')
    end = API.index('const identityCreate =', start)
    decision = API[start:end]
    assert "r.candidate_player_ids @> to_jsonb(ARRAY[p.id::text])" in decision
    assert "${body.manual === true}" in decision
    assert "'manual_override',${body.manual === true}" in decision
    assert "jsonb_array_length(r.candidate_player_ids)=0" not in decision
    assert "public.tennis_player_surname_key(r.normalized_name)=public.tennis_player_surname_key(p.normalized_name)" not in decision


def test_identity_candidate_matching_requires_given_name_and_surname_or_confirmed_alias():
    assert "given_names.observed_given=given_names.player_given" in API
    assert "public.tennis_player_surname_key(a.normalized_alias)=surnames.observed_surname" in API
    assert "a.status='confirmed' AND a.alias_type='display_name'" in API
    assert "matched.given_hits=1" in API
    assert "matched.name_hits=1 OR matched.alias_hits=1" in API
    assert "WHERE token=surnames.observed_surname" not in API


def test_exact_identity_name_is_labeled_before_alias_match():
    exact = API.index("WHEN r.normalized_name=p.normalized_name THEN 'exact'")
    alias = API.index("WHEN matched.alias_hits=1 THEN 'confirmed-alias'")
    assert exact < alias

def test_exact_identity_name_ranks_above_confirmed_alias():
    assert "CASE WHEN r.normalized_name=p.normalized_name THEN 16 WHEN matched.alias_hits=1 THEN 8 ELSE 0 END" in API
