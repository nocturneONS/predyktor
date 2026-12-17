import unittest
from pathlib import Path
from unittest.mock import patch
from datetime import date
from scripts.archive_wta_results_api import (
    _csv_row, _duration_minutes_seconds, _format_score, _metric_names,
    _surface_code, extract_match_metrics, is_singles_match, parse_match,
)


def tournament():
    return {
        "tournamentGroup": {"id": 1118, "level": "WTA 125"},
        "year": 2026, "liveScoringId": "1118", "level": "WTA 125",
        "title": "Quito Open - Quito, ECU", "startDate": "2026-11-30",
        "endDate": "2026-12-06", "surface": "Clay", "inOutdoor": "O",
        "city": "QUITO", "country": "ECU",
    }


def singles_match():
    return {
        "EventID": "1118", "EventYear": 2026, "MatchID": "LS004",
        "MatchState": "F", "DrawLevelType": "M", "DrawMatchType": "S",
        "MatchTimeStamp": "2026-12-04T14:50:33.233+00:00",
        "MatchTimeTotal": "01:11:56", "Winner": "2",
        "PlayerIDA": "317155", "PlayerIDA2": "",
        "PlayerIDB": "330233", "PlayerIDB2": "",
        "PlayerNameFirstA": "Laura", "PlayerNameLastA": "Pigossi",
        "PlayerNameFirstA2": "", "PlayerNameLastA2": "",
        "PlayerNameFirstB": "Marie", "PlayerNameLastB": "Vogt",
        "PlayerNameFirstB2": "", "PlayerNameLastB2": "",
        "ScoreSet1A": "6", "ScoreSet1B": "3",
        "ScoreSet2A": "6", "ScoreSet2B": "1",
        "ScoreSet3A": "", "ScoreSet3B": "",
        "ScoreTbSet1": "", "ScoreTbSet2": "",
        "ResultString": "L. Pigossi d M. Vogt 6-3,6-1",
        "ScoreString": "6-3,6-1",
    }


def doubles_match():
    return {
        "MatchID": "LD003", "MatchState": "F", "DrawMatchType": "D",
        "PlayerIDA": "317541", "PlayerIDA2": "330233",
        "PlayerIDB": "317155", "PlayerIDB2": "329457",
        "PlayerNameFirstA": "Miriana", "PlayerNameLastA": "Tona",
        "PlayerNameFirstA2": "Marie", "PlayerNameLastA2": "Vogt",
        "PlayerNameFirstB": "Laura", "PlayerNameLastB": "Pigossi",
        "PlayerNameFirstB2": "Darja", "PlayerNameLastB2": "Semenistaja",
        "ResultString": "M. Tona / M. Vogt d L. Pigossi / D. Semenistaja",
    }


class WTAArchiveTests(unittest.TestCase):
    def test_api_session_uses_required_wta_account_header(self):
        from scripts.archive_wta_results_api import SESSION
        self.assertEqual(SESSION.headers.get("account"), "wta")

    def test_singles_match_kept_and_doubles_rejected(self):
        self.assertTrue(is_singles_match(singles_match()))
        self.assertFalse(is_singles_match(doubles_match()))

    def test_partner_columns_reject_false_singles(self):
        match = singles_match()
        match["PlayerIDA2"] = "12345"
        self.assertFalse(is_singles_match(match))

    def test_score_uses_participant_order_not_winner_first_order(self):
        row = parse_match(singles_match(), tournament(), date(2026, 12, 4))
        self.assertEqual(row["player_a"], "Laura Pigossi")
        self.assertEqual(row["player_b"], "Marie Vogt")
        self.assertEqual(row["winner"], "Laura Pigossi")
        self.assertEqual(row["score"], "6-3 6-1")
        self.assertEqual((row["sets_a"], row["sets_b"]), (2, 0))

    def test_winner_code_three_means_participant_b(self):
        match = singles_match()
        match["Winner"] = "3"
        match["ScoreSet1A"], match["ScoreSet1B"] = "3", "6"
        match["ScoreSet2A"], match["ScoreSet2B"] = "2", "6"
        row = parse_match(match, tournament(), date(2026, 12, 4))
        self.assertEqual(row["winner"], "Marie Vogt")
        self.assertEqual(row["score"], "3-6 2-6")
        self.assertEqual((row["sets_a"], row["sets_b"]), (0, 2))

    def test_tiebreak_keeps_a_b_orientation(self):
        match = singles_match()
        match["ScoreSet1A"], match["ScoreSet1B"] = "6", "7"
        match["ScoreTbSet1"] = "1"
        self.assertEqual(_format_score(match)[0], "6-7(1) 6-1")

    def test_duration_and_surface_codes(self):
        self.assertEqual(_duration_minutes_seconds("01:24:48"), "84.48")
        self.assertEqual(_duration_minutes_seconds("02:42:23"), "162.23")
        self.assertEqual(_surface_code("Hard", "I"), "IH")
        self.assertEqual(_surface_code("Hard", "O"), "H")
        self.assertEqual(_surface_code("Clay", "O"), "C")
        self.assertEqual(_surface_code("Grass", "I"), "IG")

    def test_stats_aggregate_and_advanced_stats_are_flattened(self):
        stats = [
            {"eventyear": 2026, "eventid": "1118", "matchid": "LS002",
             "setnum": 0, "acesa": 0, "acesb": 5, "dblflta": 3,
             "dblfltb": 3, "totptswona": 43, "totptswonb": 61},
            {"eventyear": 2026, "eventid": "1118", "matchid": "LS002",
             "setnum": 1, "acesa": 0, "acesb": 2},
        ]
        advanced = {
            "teamA": {"matchTotal": {
                "shotStats": {"winnersTotal": 5, "aces": 0},
                "rallyStats": {"longestRally": 14, "averageRallyLength": 4.5},
                "violationStats": {"playerRetirement": True, "playerDisqualification": False},
            }},
            "teamB": {"matchTotal": {
                "shotStats": {"winnersTotal": 19, "aces": 5},
                "rallyStats": {"longestRally": 14, "averageRallyLength": 4.5},
            }},
        }
        result = extract_match_metrics(stats, advanced)
        self.assertEqual(result["aces"]["a"], 0)
        self.assertEqual(result["aces"]["b"], 5)
        self.assertEqual(result["totptswon"]["a"], 43)
        self.assertEqual(result["advanced_shot_stats_winners_total"]["a"], 5)
        self.assertEqual(result["advanced_shot_stats_winners_total"]["b"], 19)
        self.assertEqual(result["advanced_rally_stats_longest_rally"]["b"], 14)
        self.assertEqual(result["advanced_violation_stats_player_retirement"]["a"], 1)
        self.assertEqual(result["advanced_violation_stats_player_disqualification"]["a"], 0)

    def test_metrics_write_to_separate_csv_columns(self):
        row = {"_metrics": {"aces": {"a": 0, "b": 5}}}
        names = _metric_names([row])
        output = _csv_row({"match_date": "2026-12-04", **row}, names)
        self.assertEqual(output["stat_aces_a"], 0)
        self.assertEqual(output["stat_aces_b"], 5)

    def test_wrong_date_and_unfinished_match_are_rejected(self):
        self.assertIsNone(parse_match(singles_match(), tournament(), date(2026, 12, 5)))
        match = singles_match()
        match["MatchState"] = "P"
        self.assertIsNone(parse_match(match, tournament(), date(2026, 12, 4)))


if __name__ == "__main__":
    unittest.main()


class WTAArchiveIncrementalTests(unittest.TestCase):
    def test_csv_stats_are_reused_and_completion_is_inferred_for_legacy_rows(self):
        from scripts.archive_wta_results_api import (
            _metrics_from_csv_row, _stats_completion_from_csv,
        )
        old = {
            "stat_aces_a": "0", "stat_aces_b": "5",
            "stat_advanced_shot_stats_winners_total_a": "5",
            "stat_advanced_shot_stats_winners_total_b": "19",
        }
        metrics = _metrics_from_csv_row(old)
        self.assertEqual(metrics["aces"]["a"], "0")
        self.assertEqual(metrics["advanced_shot_stats_winners_total"]["b"], "19")
        self.assertEqual(_stats_completion_from_csv(old), (True, True))

    def test_empty_legacy_csv_row_is_incomplete(self):
        from scripts.archive_wta_results_api import _stats_completion_from_csv
        self.assertEqual(_stats_completion_from_csv({"winner": "Player A"}), (False, False))

    def test_existing_complete_match_skips_both_stats_endpoints(self):
        from scripts.archive_wta_results_api import fetch_day_matches
        match = singles_match()
        tournament_data = tournament()
        existing = {
            "match_date": "2026-12-04",
            "tournament": tournament_data["title"],
            "player_a": "Laura Pigossi", "player_b": "Marie Vogt",
            "stat_aces_a": "0", "stat_aces_b": "5",
            "stat_advanced_shot_stats_winners_total_a": "5",
            "stat_advanced_shot_stats_winners_total_b": "19",
        }
        matches_payload = {"tournament": tournament_data, "matches": [match]}
        with patch("scripts.archive_wta_results_api.discover_tournaments", return_value=[tournament_data]), \
             patch("scripts.archive_wta_results_api.api_get", return_value=matches_payload) as mocked:
            rows, diagnostics = fetch_day_matches(date(2026, 12, 4), existing_rows=[existing])
        self.assertEqual(diagnostics["skipped_complete_csv_matches"], 1)
        self.assertEqual(diagnostics["stats_endpoint_calls"], 0)
        self.assertEqual(rows[0]["_metrics"]["aces"]["a"], "0")
        self.assertEqual(mocked.call_count, 1)

    def test_existing_partial_match_only_retries_missing_endpoint(self):
        from scripts.archive_wta_results_api import fetch_day_matches
        match = singles_match()
        tournament_data = tournament()
        existing = {
            "match_date": "2026-12-04",
            "tournament": tournament_data["title"],
            "player_a": "Laura Pigossi", "player_b": "Marie Vogt",
            "stat_aces_a": "0", "stat_aces_b": "5",
        }
        advanced = {
            "teamA": {"matchTotal": {"shotStats": {"winnersTotal": 5}}},
            "teamB": {"matchTotal": {"shotStats": {"winnersTotal": 19}}},
        }
        def fake_api(path, params=None):
            if path.endswith("/matches"):
                return {"tournament": tournament_data, "matches": [match]}
            if path.endswith("/advanced-stats"):
                return advanced
            raise AssertionError("basic stats endpoint should not be called")
        with patch("scripts.archive_wta_results_api.discover_tournaments", return_value=[tournament_data]), \
             patch("scripts.archive_wta_results_api.api_get", side_effect=fake_api) as mocked:
            rows, diagnostics = fetch_day_matches(date(2026, 12, 4), existing_rows=[existing])
        self.assertEqual(diagnostics["stats_endpoint_calls"], 1)
        self.assertTrue(rows[0]["stats_basic_complete"])
        self.assertTrue(rows[0]["stats_advanced_complete"])
        self.assertIn("advanced_shot_stats_winners_total", rows[0]["_metrics"])
        self.assertEqual(mocked.call_count, 2)
