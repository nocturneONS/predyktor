import math

from src.prediction_v2.inference import (
    event_a_probability,
    orient_model_pair,
    _surface,
    resolve_event_archive_id,
    segment_for_event,
)


def test_model_order_is_sorted_archive_id_order_not_event_order():
    model_a, model_b, model_a_is_event_a = orient_model_pair("Z999", "A111")
    assert (model_a, model_b) == ("A111", "Z999")
    assert model_a_is_event_a is False
    assert math.isclose(event_a_probability(0.7, model_a_is_event_a), 0.3)


def test_model_order_preserves_event_order_when_already_sorted():
    assert orient_model_pair("A111", "Z999") == ("A111", "Z999", True)
    assert math.isclose(event_a_probability(0.7, True), 0.7)


def test_competition_label_selects_separate_segments():
    assert segment_for_event("ATP") == "ATP"
    assert segment_for_event("CHALLENGER") == "CHALLENGER"
    assert segment_for_event("WTA 125") == "WTA"


def test_missing_provider_id_uses_exact_full_name_order_independent_match():
    index = {"kicker nicolas": {"KC29"}}
    archive_id, method = resolve_event_archive_id(None, "Nicolas Kicker", index, {})
    assert archive_id == "KC29"
    assert method == "exact_full_token_set"


def test_ambiguous_name_is_not_auto_linked_and_provider_conflict_is_rejected():
    index = {"john smith": {"ID1", "ID2"}, "jane doe": {"ID3"}}
    archive_id, method = resolve_event_archive_id(None, "John Smith", index, {})
    assert archive_id is None
    assert method == "ambiguous_legacy_name"
    archive_id, method = resolve_event_archive_id("OTHER", "Jane Doe", index, {})
    assert archive_id is None
    assert method == "provider_id_name_conflict"


def test_surface_is_read_from_nested_metadata_and_normalized():
    assert _surface({"surface": None, "metadata": {"tournament": {"surface": "outdoor hard court"}}}) == "Hard"


def test_conflicting_surface_metadata_is_left_missing():
    event = {"surface": None, "metadata": {"surface": "Clay"}, "provider_payloads": [{"court_surface": "Grass"}]}
    assert _surface(event) is None
