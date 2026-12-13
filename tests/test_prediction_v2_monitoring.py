from datetime import datetime, timezone

from src.prediction_v2.monitoring import forecasts_comparable, orient_legacy_prediction, segment_for_legacy


def base_row():
    return {
        "player_a_id": "P1", "player_b_id": "P2",
        "event_player_a_archive_id": "P1", "event_player_b_archive_id": "P2",
        "event_player_a_id": "uuid-a", "event_player_b_id": "uuid-b",
        "event_player_a_name": "Novak Djokovic", "event_player_b_name": "Carlos Alcaraz",
        "player_a": "Novak Djokovic", "player_b": "Carlos Alcaraz",
        "model_probability_a": 0.7, "winner_side": "B", "result_type": "regular", "status": "settled",
    }


def test_legacy_prediction_direct_orientation():
    result = orient_legacy_prediction(base_row())
    assert result is not None
    assert result["probability_a"] == 0.7
    assert result["winner_player_id"] == "uuid-b"
    assert result["reverse"] is False


def test_legacy_prediction_reversed_orientation_is_reoriented_to_event_a():
    row = base_row()
    row.update({
        "player_a_id": "P2", "player_b_id": "P1",
        "player_a": "Carlos Alcaraz", "player_b": "Novak Djokovic",
        "model_probability_a": 0.8, "winner_side": "A",
    })
    result = orient_legacy_prediction(row)
    assert result is not None
    assert abs(result["probability_a"] - 0.2) < 1e-12
    assert result["winner_player_id"] == "uuid-b"
    assert result["reverse"] is True


def test_legacy_prediction_rejects_archive_id_name_orientation_conflict():
    row = base_row()
    row.update({"player_a": "Carlos Alcaraz", "player_b": "Novak Djokovic"})
    assert orient_legacy_prediction(row) is None


def test_legacy_prediction_requires_exact_identity_evidence():
    row = base_row()
    row.update({
        "event_player_a_archive_id": None, "event_player_b_archive_id": None,
        "player_a": "N Djokovic", "player_b": "C Alcaraz",
    })
    assert orient_legacy_prediction(row) is None


def test_segment_maps_challenger_separately_and_wta():
    assert segment_for_legacy({"tour": "ATP", "competition_level": "ATP_CHALLENGER"}) == "CHALLENGER"
    assert segment_for_legacy({"tour": "WTA", "competition_level": "WTA_TOUR"}) == "WTA"


def test_legacy_prediction_accepts_exact_reordered_full_name_tokens_without_ids():
    row = base_row()
    row.update({
        "event_player_a_archive_id": None, "event_player_b_archive_id": None,
        "event_player_a_name": "Filip Peliwo", "event_player_b_name": "Max Purcell",
        "player_a": "Peliwo Filip", "player_b": "Purcell Max",
    })
    result = orient_legacy_prediction(row)
    assert result is not None
    assert result["reverse"] is False
    assert result["probability_a"] == 0.7


def test_legacy_prediction_rejects_initials_even_when_both_sides_match():
    row = base_row()
    row.update({
        "event_player_a_archive_id": None, "event_player_b_archive_id": None,
        "event_player_a_name": "N Djokovic", "event_player_b_name": "C Alcaraz",
        "player_a": "N Djokovic", "player_b": "C Alcaraz",
    })
    assert orient_legacy_prediction(row) is None


def test_unknown_tour_is_not_mislabeled_as_atp():
    assert segment_for_legacy({"tour": "ITF", "competition_level": "ITF_MEN"}) is None


def test_model_forecasts_are_comparable_only_within_12_hours_before_start():
    start = datetime(2026, 12, 12, 12, tzinfo=timezone.utc)
    assert forecasts_comparable(
        datetime(2026, 12, 11, 23, tzinfo=timezone.utc),
        datetime(2026, 12, 12, 5, tzinfo=timezone.utc),
        start,
    )
    assert not forecasts_comparable(
        datetime(2026, 12, 11, 16, tzinfo=timezone.utc),
        datetime(2026, 12, 12, 5, tzinfo=timezone.utc),
        start,
    )
    assert not forecasts_comparable(
        datetime(2026, 12, 12, 13, tzinfo=timezone.utc),
        datetime(2026, 12, 12, 5, tzinfo=timezone.utc),
        start,
    )




def test_new_regular_results_settle_already_stored_v2_snapshots():
    from src.prediction_v2.monitoring import _settle_existing_v2_predictions

    class Cursor:
        def __init__(self):
            self.queries = []
            self.insert_params = None

        def execute(self, query, params):
            self.queries.append(query)
            if "INSERT INTO public.ml_v2_prediction_settlements" in query:
                self.insert_params = params

        def fetchall(self):
            return [(901,)]

        def fetchone(self):
            return (1,)

    cursor = Cursor()
    results = {
        "event-uuid": {
            "winner_player_id": "winner-uuid",
            "score": "6-4 6-3",
            "source_id": "legacy-77",
        }
    }

    assert _settle_existing_v2_predictions(cursor, results) == 1
    assert len(cursor.queries) == 2
    assert "model_family='ml_v2'" in cursor.queries[0]
    assert cursor.insert_params == (
        901, "winner-uuid", "winner-uuid", "6-4 6-3", "legacy-77", 901, "winner-uuid"
    )


def test_void_or_retirement_results_are_not_sent_to_v2_settlement():
    from src.prediction_v2.monitoring import _settle_existing_v2_predictions

    class Cursor:
        def execute(self, *_args):
            raise AssertionError("void results must not create settlement queries")

    assert _settle_existing_v2_predictions(Cursor(), {}) == 0


def test_canonical_event_snapshot_mismatch_rejects_rescheduled_event():
    from src.prediction_v2.monitoring import _canonical_event_snapshot_mismatch

    class Cursor:
        def execute(self, query, params):
            assert "FOR SHARE" in query
        def fetchone(self):
            return (datetime(2026, 12, 12, 13, 40, tzinfo=timezone.utc), "uuid-a", "uuid-b")

    assert _canonical_event_snapshot_mismatch(
        Cursor(), "event-1", datetime(2026, 12, 12, 13, 30, tzinfo=timezone.utc), "uuid-a", "uuid-b"
    ) == "schedule_changed"


def test_canonical_event_snapshot_accepts_exact_locked_event():
    from src.prediction_v2.monitoring import _canonical_event_snapshot_mismatch

    class Cursor:
        def execute(self, query, params):
            assert "FOR SHARE" in query
        def fetchone(self):
            return (datetime(2026, 12, 12, 13, 40, tzinfo=timezone.utc), "uuid-a", "uuid-b")

    assert _canonical_event_snapshot_mismatch(
        Cursor(), "event-1", datetime(2026, 12, 12, 13, 40, tzinfo=timezone.utc), "uuid-a", "uuid-b"
    ) is None



def test_itf_cold_start_predictions_are_excluded_from_production_monitoring():
    from src.prediction_v2.monitoring import _is_cold_start_snapshot

    assert _is_cold_start_snapshot({
        "cold_start": True,
        "player_a_identity_resolution": "itf_cold_start",
    })
    assert _is_cold_start_snapshot({
        "player_a_identity_resolution": "provider_id",
        "player_b_identity_resolution": "itf_cold_start",
    })
    assert not _is_cold_start_snapshot({
        "player_a_identity_resolution": "provider_id",
        "player_b_identity_resolution": "exact_legacy_name",
    })
