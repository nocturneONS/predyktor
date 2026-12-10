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


def test_forward_candidate_uses_all_available_rows_after_holdout_is_frozen():
    from datetime import date
    from src.prediction_v2.train import _candidate_training_rows

    rows = [
        {"_date": date(2023, 12, 31), "_label": 1},
        {"_date": date(2024, 6, 1), "_label": 0},
        {"_date": date(2025, 6, 1), "_label": 1},
        {"_date": date(2026, 12, 10), "_label": 0},
        {"_date": date(2027, 1, 1), "_label": 1},
    ]
    selected = _candidate_training_rows(rows, date(2026, 12, 10))
    assert len(selected) == 4
    assert max(row["_date"] for row in selected) == date(2026, 12, 10)
