import unittest
from datetime import date
from unittest.mock import patch
from urllib.error import HTTPError

from scripts.archive_atp_results_tns import (
    TNSNotFoundError,
    _fetch_json,
    _match_result,
    fetch_tns_matches,
)


class TNSResultParsingTests(unittest.TestCase):
    def setUp(self):
        self.target = date(2026, 12, 11)
        self.match = {
            "id": "m_1e8816895ec39295",
            "circuit": "ATP",
            "date": "2026-12-11",
            "status": "finished",
            "outcome": "normal",
            "tournament": "Next Gen ATP Finals",
            "surface": "",
            "home": {"name": "Jan Kumstat", "country": "CZE"},
            "away": {"name": "Pierluigi Basile", "country": "ITA"},
            "sets": [
                {"number": 1, "home": 4, "away": 1, "homeTB": None, "awayTB": None},
                {"number": 2, "home": 4, "away": 0, "homeTB": None, "awayTB": None},
                {"number": 3, "home": 4, "away": 1, "homeTB": None, "awayTB": None},
            ],
            "winner": "home",
        }

    def test_tns_event_matching_accepts_adjacent_result_date_for_unique_pair(self):
        from datetime import datetime, timezone
        from scripts.archive_atp_results_tns import _tns_candidates_for_event

        event = {
            "kickoff_utc": datetime(2026, 12, 7, 9, 0, tzinfo=timezone.utc),
            "player_a": "Ivan Ivanov",
            "player_b": "Jack Loge",
        }
        result = {
            "match_date": date(2026, 12, 8),
            "player_a": "Ivan Ivanov",
            "player_b": "Jack Loge",
            "source_match_id": "TNS:ivanov-loge",
        }
        self.assertEqual(_tns_candidates_for_event(event, [result]), [result])

    def test_tns_event_matching_keeps_adjacent_day_duplicates_ambiguous(self):
        from datetime import datetime, timezone
        from scripts.archive_atp_results_tns import _tns_candidates_for_event

        event = {
            "kickoff_utc": datetime(2026, 12, 7, 9, 0, tzinfo=timezone.utc),
            "player_a": "Ivan Ivanov",
            "player_b": "Jack Loge",
        }
        first = {
            "match_date": date(2026, 12, 7),
            "player_a": "Ivan Ivanov",
            "player_b": "Jack Loge",
            "source_match_id": "TNS:ivanov-loge-7",
        }
        second = {**first, "match_date": date(2026, 12, 8),
                  "source_match_id": "TNS:ivanov-loge-8"}
        self.assertEqual(len(_tns_candidates_for_event(event, [first, second])), 2)

    def test_tns_404_is_a_circuit_with_no_results_not_a_global_failure(self):
        with patch("scripts.archive_atp_results_tns.urlopen", side_effect=HTTPError(
            "https://gettennisscore.com/example", 404, "Not Found", {}, None
        )):
            with self.assertRaises(TNSNotFoundError):
                _fetch_json("https://gettennisscore.com/example")

        with patch("scripts.archive_atp_results_tns._fetch_json", side_effect=TNSNotFoundError("empty ATP page")):
            self.assertEqual(fetch_tns_matches(self.target, "atp"), [])

    def test_missing_later_page_returns_matches_already_collected(self):
        first_page = {"matches": [{"id": "match-1"}], "total": 100}
        with patch(
            "scripts.archive_atp_results_tns._fetch_json",
            side_effect=[first_page, TNSNotFoundError("no second page")],
        ):
            self.assertEqual(fetch_tns_matches(self.target, "challenger"), [{"id": "match-1"}])

    def test_next_gen_score_uses_four_game_sets(self):
        row = _match_result(self.match, "ATP", self.target)
        self.assertIsNotNone(row)
        self.assertEqual(row["winner"], "Jan Kumstat")
        self.assertEqual(row["sets_a"], 3)
        self.assertEqual(row["sets_b"], 0)
        self.assertEqual(row["source_provider"], "TNS")
        self.assertEqual(row["source_match_id"], "TNS:m_1e8816895ec39295")

    def test_standard_score_and_challenger_circuit(self):
        match = {
            **self.match,
            "id": "m_challenger_1",
            "circuit": "Challenger",
            "tournament": "Copenhagen",
            "sets": [
                {"number": 1, "home": 6, "away": 4, "homeTB": None, "awayTB": None},
                {"number": 2, "home": 3, "away": 6, "homeTB": None, "awayTB": None},
                {"number": 3, "home": 7, "away": 6, "homeTB": 7, "awayTB": 5},
            ],
            "winner": "home",
        }
        row = _match_result(match, "Challenger", self.target)
        self.assertEqual(row["tour"], "Challenger")
        self.assertEqual(row["sets_a"], 2)
        self.assertEqual(row["sets_b"], 1)
        self.assertEqual(row["score"], "6-4 3-6 7-6(7-5)")

    def test_walkover_keeps_explicit_winner_without_score(self):
        match = {
            **self.match, "outcome": "walkover", "winner": "away", "sets": [],
        }
        row = _match_result(match, "ATP", self.target)
        self.assertEqual(row["result_type"], "walkover")
        self.assertEqual(row["winner"], "Pierluigi Basile")
        self.assertEqual(row["score"], "")

    def test_live_or_wrong_date_matches_are_rejected(self):
        live = {**self.match, "status": "live"}
        wrong_date = {**self.match, "date": "2026-12-12"}
        self.assertIsNone(_match_result(live, "ATP", self.target))
        self.assertIsNone(_match_result(wrong_date, "ATP", self.target))

    def test_unknown_winner_is_not_settled(self):
        match = {**self.match, "winner": None}
        self.assertIsNone(_match_result(match, "ATP", self.target))


if __name__ == "__main__":
    unittest.main()
