from src.prediction_v2.features import build_features


def match(day, a, b, winner=1, **extra):
    row = {
        "tour": "ATP", "competition_level": "ATP_TOUR", "match_date": day,
        "player_a_id": a, "player_b_id": b, "target_a_win": winner,
        "result_type": "regular", "source_file": "fixture.csv", "source_row": 2,
        "tournament_name": "Test Open", "surface": "Hard",
    }
    row.update(extra)
    return row


def test_same_day_matches_do_not_leak_into_each_other_but_next_day_can_use_them():
    rows = [
        match("2026-01-01", "A", "B", 1, postmatch_ace_a="10", postmatch_ace_b="2"),
        match("2026-01-01", "A", "C", 0, postmatch_ace_a="4", postmatch_ace_b="8", source_row=3),
        match("2026-01-02", "A", "D", 1, postmatch_ace_a="6", postmatch_ace_b="3", source_row=4),
    ]
    features, report = build_features(rows)
    by_day = {(r["match_date"], r["player_b_id"]): r for r in features}
    same_day = by_day[("2026-01-01", "C")]
    next_day = by_day[("2026-01-02", "D")]
    assert same_day["a_matches_prior"] == 0
    assert same_day["a_elo_pre"] == 1500.0
    assert next_day["a_matches_prior"] == 2
    assert next_day["a_last10_aces_avg"] == 7.0
    assert report["training_eligible_rows"] == 3


def test_postmatch_stats_never_become_features_for_their_own_match():
    rows = [
        match("2026-01-01", "A", "B", 1, postmatch_ace_a="12", postmatch_ace_b="3"),
        match("2026-01-02", "A", "C", 1, postmatch_ace_a="5", postmatch_ace_b="2", source_row=3),
    ]
    features, _ = build_features(rows)
    first, second = features
    assert first["a_last10_aces_avg"] is None
    assert second["a_last10_aces_avg"] == 12.0


def test_walkovers_and_duplicate_match_rows_are_flagged_or_removed():
    rows = [
        match("2026-01-01", "A", "B", 1),
        match("2026-01-01", "A", "B", 1, source_row=3),
        match("2026-01-02", "C", "D", 1, result_type="walkover", source_row=4),
    ]
    features, report = build_features(rows)
    assert len(features) == 2
    assert report["duplicate_rows_removed"] == 1
    assert sum(r["training_eligible"] for r in features) == 1


def test_unlabeled_upcoming_fixture_gets_features_without_updating_history():
    rows = [
        match("2026-01-01", "A", "B", 1, postmatch_ace_a="12", postmatch_ace_b="3"),
        {
            "tour": "ATP", "competition_level": "ATP_TOUR",
            "match_date": "2026-01-02", "player_a_id": "A", "player_b_id": "C",
            "event_id": "event-123", "tournament_name": "Test Open",
            "surface": None, "result_type": "scheduled",
        },
        {
            "tour": "ATP", "competition_level": "ATP_TOUR",
            "match_date": "2026-01-02", "player_a_id": "A", "player_b_id": "D",
            "event_id": "event-456", "tournament_name": "Test Open",
            "surface": None, "result_type": "scheduled",
        },
        match("2026-01-03", "A", "E", 1, source_row=5),
    ]
    features, report = build_features(rows)
    upcoming = [row for row in features if row.get("event_id")]
    next_day = next(row for row in features if row["match_date"] == "2026-01-03")
    assert len(upcoming) == 2
    assert all(row["target_a_win"] is None for row in upcoming)
    assert all(row["training_eligible"] is False for row in upcoming)
    assert all(row["a_matches_prior"] == 1 for row in upcoming)
    assert all(row["a_last10_aces_avg"] == 12.0 for row in upcoming)
    assert next_day["a_matches_prior"] == 1
    assert report["prediction_only_rows"] == 2
