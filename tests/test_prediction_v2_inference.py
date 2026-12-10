import math\n\nfrom src.prediction_v2.inference import event_a_probability, orient_model_pair, segment_for_event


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
