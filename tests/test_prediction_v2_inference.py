import math

from src.prediction_v2.inference import (
    event_a_probability,
    orient_model_pair,
    competition_level_for_event,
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


def test_ambiguous_name_is_not_auto_linked_but_known_provider_id_is_authoritative():
    index = {"john smith": {"ID1", "ID2"}, "jane doe": {"ID3"}}
    archive_id, method = resolve_event_archive_id(None, "John Smith", index, {})
    assert archive_id is None
    assert method == "ambiguous_legacy_name"
    # A canonical profile's linked archive ID wins even if the current
    # provider/display spelling differs from the historical archive name.
    archive_id, method = resolve_event_archive_id("ID3", "Jane D.", index, {})
    assert archive_id == "ID3"
    assert method == "provider_id"


def test_unknown_provider_id_falls_back_to_name_resolution():
    index = {"jane doe": {"ID3"}}
    archive_id, method = resolve_event_archive_id("UNKNOWN", "Doe Jane", index, {})
    assert archive_id == "ID3"
    assert method == "exact_full_token_set"


def test_surface_is_read_from_nested_metadata_and_normalized():
    assert _surface({"surface": None, "metadata": {"tournament": {"surface": "outdoor hard court"}}}) == "Hard"


def test_conflicting_surface_metadata_is_left_missing():
    event = {"surface": None, "metadata": {"surface": "Clay"}, "provider_payloads": [{"court_surface": "Grass"}]}
    assert _surface(event) is None



def test_surface_falls_back_to_exact_tournament_archive_history():
    historical = [
        {"tour": "ATP", "competition_level": "CHALLENGER",
         "tournament_name": "Tenerife Challenger", "surface": "Hard"},
        {"tour": "ATP", "competition_level": "CHALLENGER",
         "tournament_name": "Tenerife Challenger", "surface": "Hard"},
        {"tour": "ATP", "competition_level": "ATP_TOUR",
         "tournament_name": "Tenerife Challenger", "surface": "Clay"},
    ]
    event = {
        "surface": None, "tournament_name": "Tenerife Challenger",
        "competition_label": "ATP Challenger",
    }
    assert _surface(event, historical) == "Hard"


def test_surface_archive_lookup_keeps_conflicting_tournament_history_missing():
    historical = [
        {"competition_level": "CHALLENGER", "tournament_name": "Example Challenger", "surface": "Hard"},
        {"competition_level": "CHALLENGER", "tournament_name": "Example Challenger", "surface": "Clay"},
    ]
    event = {
        "surface": None, "tournament_name": "Example Challenger",
        "competition_label": "Challenger",
    }
    assert _surface(event, historical) is None


def test_surface_archive_lookup_requires_exact_tournament_name():
    historical = [
        {"competition_level": "CHALLENGER", "tournament_name": "Example Challenger", "surface": "Hard"},
    ]
    event = {
        "surface": None, "tournament_name": "Example Challenger Finals",
        "competition_label": "Challenger",
    }
    assert _surface(event, historical) is None



def test_surface_uses_approved_calendar_edition_mapping():
    event = {
        "surface": None,
        "metadata": {},
        "tournament_name": "Rio de Janeiro Challenger",
        "competition_label": "CHALLENGER",
        "scheduled_at": "2026-12-14T10:00:00+00:00",
        "calendar_tournament_id": "calendar-edition-2026",
        "calendar_season": 2026,
        "calendar_tournament_name": "Rio de Janeiro",
        "calendar_city": "Rio de Janeiro",
        "calendar_date": "2026-12-14",
        "calendar_surface": "Clay",
        "calendar_mapping_approved": True,
    }
    assert _surface(event) == "Clay"


def test_surface_does_not_use_unapproved_calendar_mapping():
    event = {
        "surface": None,
        "metadata": {},
        "calendar_tournament_id": "calendar-edition-2026",
        "calendar_surface": "Hard",
        "calendar_mapping_approved": False,
    }
    assert _surface(event) is None


def test_surface_rejects_approved_calendar_mapping_for_wrong_tournament_edition():
    event = {
        "surface": None,
        "tournament_name": "Nonthaburi 4 Challenger",
        "scheduled_at": "2026-12-14T03:05:00+00:00",
        "calendar_tournament_id": "nonthaburi-3",
        "calendar_tournament_name": "Nonthaburi 3",
        "calendar_city": "Nonthaburi 3",
        "calendar_date": "2026-12-07",
        "calendar_surface": "Hard",
        "calendar_mapping_approved": True,
    }
    assert _surface(event) is None


def test_surface_uses_unique_exact_calendar_edition_match():
    event = {
        "surface": None,
        "tournament_name": "Nonthaburi 4 Challenger Kwalifikacje",
        "scheduled_at": "2026-12-14T03:05:00+00:00",
        "calendar_exact_candidate_count": 1,
        "calendar_exact_tournament_name": "Nonthaburi 4",
        "calendar_exact_city": "Nonthaburi 4",
        "calendar_exact_date": "2026-12-14",
        "calendar_exact_surface": "Hard",
    }
    assert _surface(event) == "Hard"


def test_surface_does_not_use_ambiguous_exact_calendar_match():
    event = {
        "surface": None,
        "tournament_name": "Blumenau Challenger",
        "scheduled_at": "2026-12-14T13:30:00+00:00",
        "calendar_exact_candidate_count": 2,
        "calendar_exact_tournament_name": "Blumenau",
        "calendar_exact_city": "Blumenau",
        "calendar_exact_date": "2026-12-14",
        "calendar_exact_surface": "Clay",
    }
    assert _surface(event) is None


def test_surface_uses_provider_location_hint_for_same_week_calendar_match():
    event = {
        "surface": None,
        "tournament_name": "Challenger",
        "competition_label": "CHALLENGER",
        "scheduled_at": "2026-12-15T15:00:00+00:00",
        "provider_payloads": [
            {"location": "ATP Challenger La Paz 2, Bolivia Men Singles"}
        ],
        "calendar_exact_candidate_count": 1,
        "calendar_exact_tournament_name": "La Paz 2",
        "calendar_exact_city": "La Paz 2",
        "calendar_exact_date": "2026-12-14",
        "calendar_exact_surface": "Clay",
    }
    assert _surface(event) == "Clay"


def test_surface_does_not_match_reused_provider_hint_to_wrong_calendar_edition():
    event = {
        "surface": None,
        "tournament_name": "Challenger",
        "competition_label": "CHALLENGER",
        "scheduled_at": "2026-12-15T15:00:00+00:00",
        "provider_payloads": [
            {"location": "ATP Challenger La Paz 2, Bolivia Men Singles"}
        ],
        "calendar_exact_candidate_count": 1,
        "calendar_exact_tournament_name": "La Paz 1",
        "calendar_exact_city": "La Paz 1",
        "calendar_exact_date": "2026-12-14",
        "calendar_exact_surface": "Clay",
    }
    assert _surface(event) is None


def test_event_sql_resolves_calendar_by_same_week_and_tour():
    from src.prediction_v2.inference import EVENTS_SQL

    assert "calendar_exact_candidate_count" in EVENTS_SQL
    assert "date_trunc('week', e.scheduled_at)" in EVENTS_SQL
    assert "position(lower(c.city)" in EVENTS_SQL
    assert "ep_hint.raw_payload->>'location'" in EVENTS_SQL
    assert "ep_hint.raw_payload->>'tournamentSeoName'" in EVENTS_SQL
    assert "THEN 'WTA'" in EVENTS_SQL
    assert "THEN 'Challenger'" in EVENTS_SQL


def test_surface_conflict_between_provider_and_calendar_stays_missing():
    event = {
        "surface": "Grass",
        "metadata": {},
        "provider_payloads": [],
        "tournament_name": "Rio de Janeiro Challenger",
        "scheduled_at": "2026-12-14T10:00:00+00:00",
        "calendar_tournament_id": "calendar-edition-2026",
        "calendar_tournament_name": "Rio de Janeiro",
        "calendar_city": "Rio de Janeiro",
        "calendar_date": "2026-12-14",
        "calendar_surface": "Hard",
        "calendar_mapping_approved": True,
    }
    assert _surface(event) is None


def test_heterogeneous_odds_snapshots_export_all_model_columns(tmp_path):
    import csv
    from src.prediction_v2.inference import _write_dict_rows

    snapshots = [
        {"event_id": "event-without-prediction", "provider": "book", "odds_a": 2.0},
        {
            "event_id": "event-with-prediction", "provider": "book", "odds_a": 1.8,
            "model_probability_a": 0.61, "model_probability_b": 0.39,
            "model_version": "v2:atp:2026:abc123",
        },
    ]
    path = tmp_path / "prematch_odds_snapshots.csv"

    _write_dict_rows(path, snapshots, ["event_id", "provider", "odds_a"])

    with path.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        rows = list(reader)

    assert reader.fieldnames == [
        "event_id", "provider", "odds_a", "model_probability_a",
        "model_probability_b", "model_version",
    ]
    assert rows[0]["model_probability_a"] == ""
    assert rows[1]["model_probability_a"] == "0.61"
    assert rows[1]["model_probability_b"] == "0.39"
    assert rows[1]["model_version"] == "v2:atp:2026:abc123"


def test_empty_odds_snapshot_export_keeps_minimal_header(tmp_path):
    import csv
    from src.prediction_v2.inference import _write_dict_rows

    path = tmp_path / "prematch_odds_snapshots.csv"
    _write_dict_rows(path, [], ["event_id", "provider", "market_id", "odds_a", "odds_b"])

    with path.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        assert reader.fieldnames == ["event_id", "provider", "market_id", "odds_a", "odds_b"]
        assert list(reader) == []


def test_event_archive_provider_lookup_is_case_insensitive_and_tour_scoped():
    from src.prediction_v2.inference import EVENTS_SQL

    assert "lower(pi.provider)" in EVENTS_SQL
    assert "'predyktor_archive:wta'" in EVENTS_SQL
    assert "'predyktor_archive:atp'" in EVENTS_SQL
    assert "'predyktor_archive:WTA'" not in EVENTS_SQL
    assert "'predyktor_archive:ATP'" not in EVENTS_SQL


def test_wta_challenger_metadata_overrides_generic_challenger_label():
    from src.prediction_v2.inference import competition_level_for_event

    event = {
        "tournament_name": "Limoges WTA Challenger",
        "provider_payloads": [{"categorySeoName": "wta-125-x"}],
    }
    segment = segment_for_event(
        "CHALLENGER", event["tournament_name"], event["provider_payloads"]
    )
    assert segment == "WTA"
    assert competition_level_for_event(event, segment) == "WTA_125"


def test_regular_challenger_remains_atp_challenger_segment():
    event = {"tournament_name": "Nonthaburi Challenger", "provider_payloads": []}
    segment = segment_for_event("CHALLENGER", event["tournament_name"], event["provider_payloads"])
    assert segment == "CHALLENGER"
    from src.prediction_v2.inference import competition_level_for_event
    assert competition_level_for_event(event, segment) == "CHALLENGER"


def test_segment_uses_tournament_metadata_when_competition_label_is_country():
    assert segment_for_event("Brazylia", "ATP Challenger Blumenau") == "CHALLENGER"


def test_event_archive_provider_lookup_uses_wta_tournament_metadata():
    from src.prediction_v2.inference import EVENTS_SQL

    assert "e.tournament_name" in EVENTS_SQL
    assert "categorySeoName" in EVENTS_SQL
    assert "tournamentSeoName" in EVENTS_SQL


def test_neon_identity_index_loads_lowercase_and_uppercase_archive_providers():
    from src.prediction_v2.identity import load_neon_identity_index

    class Cursor:
        sql = ""

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql):
            self.sql = sql

        def fetchall(self):
            return [
                {
                    "normalized_name": "tamara korpatsch",
                    "provider_player_id": "211337",
                    "provider": "predyktor_archive:wta",
                },
                {
                    "normalized_name": "anna friedsam",
                    "provider_player_id": "204431",
                    "provider": "predyktor_archive:WTA",
                },
                {
                    "normalized_name": "atp-only player",
                    "provider_player_id": "ATP001",
                    "provider": "predyktor_archive:atp",
                },
            ]

    class Connection:
        def __init__(self):
            self.cursor_instance = Cursor()

        def cursor(self):
            return self.cursor_instance

    connection = Connection()
    index = load_neon_identity_index(connection, "WTA")

    assert index == {
        "tamara korpatsch": {"211337"},
        "anna friedsam": {"204431"},
    }
    assert "lower(pi.provider)" in connection.cursor_instance.sql


def test_legacy_wta_challenger_label_is_wta_125_not_atp_challenger():
    event = {
        "competition_label": "CHALLENGER",
        "tournament_name": "Limoges WTA Challenger",
        "provider_payloads": [],
    }
    segment = segment_for_event(
        event["competition_label"], event["tournament_name"], event["provider_payloads"]
    )
    assert segment == "WTA"
    assert competition_level_for_event(event, segment) == "WTA_125"


def test_provider_legacy_wta_challenger_name_maps_to_wta_125():
    event = {
        "competition_label": "CHALLENGER",
        "tournament_name": "Limoges",
        "provider_payloads": [{"competition_name": "Limoges WTA Challenger"}],
    }
    segment = segment_for_event(
        event["competition_label"], event["tournament_name"], event["provider_payloads"]
    )
    assert segment == "WTA"
    assert competition_level_for_event(event, segment) == "WTA_125"


def test_wta_125_provider_category_maps_to_wta_125_without_challenger_word():
    event = {
        "competition_label": "WTA_125",
        "tournament_name": "Quito",
        "provider_payloads": [{"categorySeoName": "wta-125-x"}],
    }
    segment = segment_for_event(
        event["competition_label"], event["tournament_name"], event["provider_payloads"]
    )
    assert segment == "WTA"
    assert competition_level_for_event(event, segment) == "WTA_125"


def test_atp_challenger_is_not_reclassified_as_wta_125():
    event = {
        "competition_label": "CHALLENGER",
        "tournament_name": "Blumenau ATP Challenger",
        "provider_payloads": [],
    }
    segment = segment_for_event(
        event["competition_label"], event["tournament_name"], event["provider_payloads"]
    )
    assert segment == "CHALLENGER"
    assert competition_level_for_event(event, segment) == "CHALLENGER"



def test_itf_verified_identity_is_used_only_for_unmapped_cold_start_player():
    archive = {"known player": {"ATP001"}}
    itf = {"new player": {"itf:800000001"}}
    assert resolve_event_archive_id(None, "New Player", archive, {}, itf) == (
        "itf:800000001", "itf_cold_start"
    )


def test_itf_cold_start_never_overrides_ambiguous_archive_identity():
    archive = {"alex smith": {"ATP001", "ATP002"}}
    itf = {"alex smith": {"itf:800000002"}}
    assert resolve_event_archive_id(None, "Alex Smith", archive, {}, itf) == (
        None, "ambiguous_legacy_name"
    )


def test_itf_cold_start_does_not_override_existing_archive_identity():
    archive = {"jane doe": {"ATP003"}}
    itf = {"jane doe": {"itf:800000003"}}
    assert resolve_event_archive_id(None, "Jane Doe", archive, {}, itf) == (
        "ATP003", "exact_legacy_name"
    )
