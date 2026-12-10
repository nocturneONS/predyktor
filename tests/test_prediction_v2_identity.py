from src.prediction_v2.identity import merge_identity_indexes


def test_merge_identity_indexes_unions_sources_and_normalizes_keys():
    merged = merge_identity_indexes(
        {"Joao Sousa": {"ATP-1"}},
        {"joão sousa": {"ATP-1"}, "J. Sousa": {"ATP-2"}},
    )
    assert merged["joao sousa"] == {"ATP-1"}
    assert merged["j sousa"] == {"ATP-2"}


def test_identity_conflicts_are_preserved_not_silently_overwritten():
    merged = merge_identity_indexes(
        {"Alex Smith": {"ATP-1"}},
        {"alex smith": {"ATP-2"}},
    )
    assert merged["alex smith"] == {"ATP-1", "ATP-2"}
