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



def test_load_neon_cold_start_identity_index_uses_only_verified_tour_scoped_itf_ids():
    from src.prediction_v2.identity import load_neon_cold_start_identity_index

    class Cursor:
        sql = ""
        params = None

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql, params):
            self.sql = sql
            self.params = params

        def fetchall(self):
            return [
                {"normalized_name": "tai leonard sach", "provider_player_id": "800513443"},
                {"normalized_name": "sach tai leonard", "provider_player_id": "800513443"},
            ]

    class Connection:
        def __init__(self):
            self.cursor_instance = Cursor()

        def cursor(self):
            return self.cursor_instance

    connection = Connection()
    index = load_neon_cold_start_identity_index(connection, "ATP")
    assert index == {
        "tai leonard sach": {"itf:800513443"},
        "sach tai leonard": {"itf:800513443"},
    }
    assert connection.cursor_instance.params == ("ATP",)
    assert "lower(pi.provider) = 'itf'" in connection.cursor_instance.sql
    assert "identity_verified" in connection.cursor_instance.sql
    assert "metadata->>'tour'" in connection.cursor_instance.sql


def test_load_neon_cold_start_identity_index_rejects_unknown_tour():
    import pytest
    from src.prediction_v2.identity import load_neon_cold_start_identity_index

    with pytest.raises(ValueError):
        load_neon_cold_start_identity_index(object(), "CHALLENGER")
