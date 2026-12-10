def test_temperature_one_preserves_probabilities():
    import numpy as np
    from src.prediction_v2.train import apply_temperature

    probabilities = np.array([0.1, 0.35, 0.7, 0.9])
    assert np.allclose(apply_temperature(probabilities, 1.0), probabilities)


def test_temperature_fit_returns_positive_bounded_value():
    import numpy as np
    from src.prediction_v2.train import fit_temperature

    labels = [0, 0, 1, 1, 1, 0, 1, 0]
    probabilities = np.array([0.2, 0.3, 0.6, 0.7, 0.8, 0.4, 0.9, 0.1])
    temperature = fit_temperature(labels, probabilities)
    assert 0.25 <= temperature <= 4.0


def test_challenger_is_separate_from_atp_tour_but_wta_125_uses_wta_group():
    from src.prediction_v2.train import _group

    assert _group({"tour": "ATP", "competition_level": "CHALLENGER"}) == "CHALLENGER"
    assert _group({"tour": "ATP", "competition_level": "ATP_TOUR"}) == "ATP"
    assert _group({"tour": "WTA", "competition_level": "WTA_125"}) == "WTA"
