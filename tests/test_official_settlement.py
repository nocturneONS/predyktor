import json
import unittest
from datetime import date, datetime
from unittest.mock import patch

from scripts.settle_event_results import _oriented_tdi_result

from src.settlement import (
    completed_score,
    parse_next_gen_score_sets,
    fetch_atp_results,
    fetch_wta_results,
    find_match_candidates,
    _oriented_result,
    normalize_name,
    parse_atp_archive_cards,
    parse_atp_current_event_cards,
    parse_atp_results_page,
    parse_score_sets,
    parse_tournament_date_range,
    tournament_name_matches,
)


class OfficialSettlementParserTests(unittest.TestCase):

    def test_tdi_result_orientation_flips_winner_for_reversed_players(self):
        event = {"player_a": "Basile Pierluigi", "player_b": "Kouame Moise"}
        source_result = {
            "player_a": "Kouame Moise", "player_b": "Basile Pierluigi",
            "winner_side": "A", "result_type": "regular",
            "score_raw": "2-4 2-4 4-1 4-3(11-9) 4-3(9-7)",
            "set_score_a": 2, "set_score_b": 3,
        }
        oriented = _oriented_tdi_result(event, source_result)
        self.assertEqual(oriented["winner_side"], "B")
        self.assertEqual(oriented["winner_name"], "Kouame Moise")
        self.assertEqual(oriented["score_raw"], "4-2 4-2 1-4 3-4(9-11) 3-4(7-9)")
        self.assertEqual((oriented["set_score_a"], oriented["set_score_b"]), (3, 2))

    def test_name_normalization_is_accent_and_punctuation_insensitive(self):
        self.assertEqual(normalize_name("Łukasz Kubot"), "lukasz kubot")
        self.assertEqual(normalize_name("Moutet-Carreno"), "moutet carreno")

    def test_score_parser_counts_sets_not_tiebreak_points(self):
        self.assertEqual(parse_score_sets("6-2 7-6(1)"), (2, 0))
        self.assertEqual(parse_score_sets("5-7, 7-6(4), 6-4"), (2, 1))
        self.assertIsNone(parse_score_sets("6-4, 2-1 RET"))

    def test_next_gen_parser_counts_first_to_four_sets_and_ignores_tiebreak_points(self):
        self.assertEqual(parse_next_gen_score_sets("4-2 2-4 4-1 3-4 4-3"), (3, 2))
        self.assertEqual(parse_next_gen_score_sets("4-3(7-5) 3-4 4-1 3-4 4-3(8-6)"), (3, 2))
        self.assertEqual(parse_next_gen_score_sets("4-3 (8:6), 4-2, 4-1"), (3, 0))
        # Actual Next Gen score: Kouame won 3:2; parenthetical numbers are TB points.
        self.assertEqual(
            parse_next_gen_score_sets("2-4 2-4 4-1 4-3 (11-9) 4-3 (9-7)"),
            (3, 2),
        )
        self.assertTrue(completed_score((3, 2), 5, next_gen=True))
        self.assertTrue(completed_score((3, 0), 3, next_gen=True))
        self.assertFalse(completed_score((2, 1), 5, next_gen=True))
        self.assertFalse(completed_score((2, 2), 5, next_gen=True))

    def test_completed_score_respects_match_format(self):
        self.assertTrue(completed_score((2, 1), 3))
        self.assertTrue(completed_score((3, 2), 5))
        self.assertFalse(completed_score((2, 0), 5))
        self.assertFalse(completed_score((1, 1), 3))

    def test_exact_player_pair_allows_one_day_timezone_boundary(self):
        prediction = {
            "kickoff_utc": __import__("datetime").datetime(2026, 12, 7, 0, 30),
            "player_a": "Matisse Bobichon",
            "player_b": "Daniel Rincon",
        }
        official = [{
            "match_date": date(2026, 12, 6),
            "player_a": "Daniel Rincon",
            "player_b": "Matisse Bobichon",
        }]
        self.assertEqual(len(find_match_candidates(prediction, official)), 1)
        official.append({
            "match_date": date(2026, 12, 8),
            "player_a": "Daniel Rincon",
            "player_b": "Matisse Bobichon",
        })
        self.assertEqual(len(find_match_candidates(prediction, official)), 2)

    def test_surname_pair_matches_abbreviated_and_reordered_player_names(self):
        prediction = {
            "kickoff_utc": datetime(2026, 12, 8, 10, 0),
            "player_a": "Hernandez Serrano J.A.",
            "player_b": "Ambrogi L.E.",
            "tourney_name": "Kopenhaga",
        }
        official = [{
            "tour": "CHALLENGER",
            "match_date": date(2026, 12, 8),
            "player_a": "J.A. Hernandez Serrano",
            "player_b": "L.E. Ambrogi",
            "tournament": "3179",
            "tournament_slug": "copenhagen",
        }]
        self.assertEqual(len(find_match_candidates(prediction, official)), 1)

        # The feed event label can differ from TDI's city; a unique pair on
        # the same date/tour remains matchable even when the slug differs.
        wrong_city = [{**official[0], "tournament_slug": "monastir"}]
        self.assertEqual(len(find_match_candidates(prediction, wrong_city)), 1)
 
    def test_surname_fallback_handles_surname_first_canonical_names(self):
        prediction = {
            "kickoff_utc": datetime(2026, 12, 9, 10, 0),
            "player_a": "Dellavedova Matthew",
            "player_b": "Delage Pierre",
            "tourney_name": "Nonthaburi 3 Challenger",
        }
        official = [{
            "tour": "CHALLENGER",
            "match_date": date(2026, 12, 9),
            "player_a": "M. Dellavedova",
            "player_b": "P. Delage",
            "tournament": "Nonthaburi Challenger",
            "tournament_slug": "nonthaburi",
        }]
        self.assertEqual(len(find_match_candidates(prediction, official)), 1)

    def test_archive_date_range_supports_same_and_cross_month_events(self):
        same_month = parse_tournament_date_range("6 - 11 January, 2026", 2026)
        cross_month = parse_tournament_date_range("30 December, 2025 - 4 January, 2026", 2026)
        self.assertEqual(same_month, (date(2026, 1, 6), date(2026, 1, 11)))
        self.assertEqual(cross_month, (date(2025, 12, 30), date(2026, 1, 4)))

    def test_archive_cards_extract_results_url_and_tournament_context(self):
        html = """
        <div class="tournament-card">
          <h3>Copenhagen Challenger</h3>
          <p>Copenhagen, Denmark | 30 November, 2026 - 6 December, 2026</p>
          <a href="/en/scores/archive/copenhagen/3179/2026/results">Results</a>
        </div>
        """
        cards = parse_atp_archive_cards(html, 2026)
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["event_id"], "3179")
        self.assertEqual(cards[0]["date_start"], date(2026, 11, 30))
        self.assertEqual(cards[0]["date_end"], date(2026, 12, 6))
        self.assertTrue(tournament_name_matches("Kopenhaga", cards[0]["text"]))

    def test_city_alias_matches_atp_url_slug_without_tournament_title(self):
        # Feed label is localized; ATP's URL slug is English and card text
        # may contain only the date range.
        self.assertTrue(tournament_name_matches(
            "Kopenhaga", "7 - 13 December, 2026", "copenhagen"
        ))
        self.assertTrue(tournament_name_matches(
            "Copenhagen Challenger Kwalifikacje",
            "7 - 13 December, 2026", "copenhagen"
        ))
        self.assertTrue(tournament_name_matches(
            "Nonthaburi 3 Challenger",
            "7 - 13 December, 2026", "nonthaburi"
        ))
        self.assertTrue(tournament_name_matches(
            "Rio de Janeiro Challenger",
            "7 - 13 December, 2026", "rio-de-janeiro"
        ))
        self.assertFalse(tournament_name_matches(
            "Kopenhaga", "7 - 13 December, 2026", "monastir"
        ))

    def test_current_scores_hub_extracts_active_event_results_url(self):
        html = """
        <section class="event-card">
          <h3>Nonthaburi Challenger</h3>
          <p>Nonthaburi, Thailand | 7 - 13 December, 2026</p>
          <a href="/en/scores/current/nonthaburi/2891/results">Results</a>
        </section>
        """
        cards = parse_atp_current_event_cards(html, 2026)
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["event_id"], "2891")
        self.assertEqual(
            cards[0]["url"],
            "https://www.atptour.com/en/scores/current/nonthaburi/2891/results",
        )
        self.assertEqual(cards[0]["date_start"], date(2026, 12, 7))
        self.assertEqual(cards[0]["date_end"], date(2026, 12, 13))
        self.assertTrue(tournament_name_matches("Nonthaburi Challenger", cards[0]["text"]))

    def test_atp_results_page_extracts_date_players_winner_and_score(self):
        html = """
        <html><body>
          <div class="match-day-heading">Sun, 06 December, 2026 Day (1)</div>
          <div class="match">
            <div class="match-stats">
              <div class="stats-item">
                <div class="player-info"><div class="name">
                  <a href="/en/players/daniel-medvedev/mm58/overview">Daniil Medvedev</a>
                </div></div>
                <div class="winner"></div>
                <div class="scores"><div class="score-item"><span>6</span></div></div>
              </div>
              <div class="stats-item">
                <div class="player-info"><div class="name">
                  <a href="/en/players/brandon-nakashima/n0ae/overview">Brandon Nakashima</a>
                </div></div>
                <div class="scores"><div class="score-item"><span>2</span></div></div>
              </div>
            </div>
            <div class="match-footer">
              <a href="/en/scores/stats-centre/archive/2026/339/ms100">Stats</a>
            </div>
            <div class="match-notes">
              Game Set and Match Daniil Medvedev.
              Daniil Medvedev wins the match 6-2 7-6(1).
            </div>
          </div>
          <div class="match">
            <div class="stats-item">
              <a href="/en/players/player-one/a001/overview">Player One</a>
              <div class="winner"></div>
              <div class="score-item">6</div>
            </div>
            <div class="stats-item">
              <a href="/en/players/player-two/a002/overview">Player Two</a>
              <div class="score-item">4</div>
            </div>
            <div class="match-duration">01:20:00</div>
          </div>
        </body></html>
        """
        results = parse_atp_results_page(
            html, "ATP", "339", 2026,
            "https://www.atptour.com/en/scores/archive/brisbane/339/2026/results",
        )
        self.assertEqual(len(results), 1)
        result = results[0]
        self.assertEqual(result["match_date"], date(2026, 12, 6))
        self.assertEqual(result["player_a"], "Daniil Medvedev")
        self.assertEqual(result["player_b"], "Brandon Nakashima")
        self.assertEqual(result["winner_side"], "A")
        self.assertEqual((result["set_score_a"], result["set_score_b"]), (2, 0))
        self.assertEqual(result["source_match_id"], "ATP:339:2026:ms100")

    @patch("src.settlement.fetch_text")
    def test_active_challenger_falls_back_to_current_event_results(self, fetch_mock):
        archive = """
        <div class="tournament-card">
          <h3>Nonthaburi Challenger</h3>
          <p>Nonthaburi, Thailand | 7 - 13 December, 2026</p>
          <a href="/en/scores/archive/nonthaburi/2890/2026/results">Results</a>
        </div>
        """
        current = """
        <section class="event-card">
          <h3>Nonthaburi Challenger</h3>
          <p>Nonthaburi, Thailand | 7 - 13 December, 2026</p>
          <a href="/en/scores/current/nonthaburi/2891/results">Results</a>
        </section>
        """
        results_page = """
        <div class="match-day-heading">Tue, 08 December, 2026 Day (2)</div>
        <div class="match">
          <div class="stats-item">
            <a href="/en/players/player-one/a001/overview">Player One</a>
            <div class="winner"></div>
            <div class="score-item">6</div>
          </div>
          <div class="stats-item">
            <a href="/en/players/player-two/a002/overview">Player Two</a>
            <div class="score-item">4</div>
          </div>
          <div class="match-notes">Player One wins the match 6-4 6-3.</div>
        </div>
        """

        def fake_fetch(url, origin=None):
            if "results-archive" in url:
                return archive
            if url.rstrip("/").endswith("/scores/current"):
                return current
            if "/scores/archive/nonthaburi/2890/2026/results" in url:
                return "<html><body>No completed matches on stale archive page.</body></html>"
            if "/scores/current/nonthaburi/2891/results" in url:
                return results_page
            raise AssertionError(f"Unexpected ATP URL: {url}")

        fetch_mock.side_effect = fake_fetch
        predictions = [{
            "kickoff_utc": datetime(2026, 12, 8, 10, 0),
            "tourney_name": "Nonthaburi Challenger",
            "player_a": "Player One",
            "player_b": "Player Two",
        }]
        results = fetch_atp_results(predictions, "CHALLENGER")
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["source_match_id"], "ATP:2891:2026:player one:player two")
        self.assertEqual(results[0]["winner_side"], "A")

    def test_atp_parser_ignores_doubles_cards(self):
        html = """
        <div class="match-day-heading">Sun, 06 December, 2026 Day (1)</div>
        <div class="match">
          <div class="stats-item">
            <a href="/en/players/player-one/a001/overview">Player One</a>
            <a href="/en/players/player-two/a002/overview">Player Two</a>
          </div>
          <div class="stats-item">
            <a href="/en/players/player-three/a003/overview">Player Three</a>
            <a href="/en/players/player-four/a004/overview">Player Four</a>
          </div>
          <div class="match-notes">Game Set and Match Player One. Player One wins the match 6-2 6-2.</div>
        </div>
        """
        results = parse_atp_results_page(
            html, "CHALLENGER", "3179", 2026,
            "https://www.atptour.com/en/scores/archive/copenhagen/3179/2026/results",
        )
        self.assertEqual(results, [])

    @patch("src.settlement.fetch_text")
    def test_wta_api_uses_final_singles_and_player_order_codes(self, fetch_mock):
        tournaments = {
            "pageInfo": {"numPages": 1},
            "content": [{
                "tournamentGroup": {"id": 1118, "name": "QUITO 125"},
                "year": 2026,
                "title": "Quito Open - Quito, ECU",
            }],
        }
        matches = {
            "matches": [
                {
                    "MatchID": "LS001", "MatchState": "F", "DrawMatchType": "S",
                    "MatchTimeStamp": "2026-12-06T15:52:28.797+00:00",
                    "PlayerIDA": "321834", "PlayerIDB": "329457",
                    "PlayerNameFirstA": "Ipek", "PlayerNameLastA": "Oz",
                    "PlayerNameFirstB": "Darja", "PlayerNameLastB": "Semenistaja",
                    "Winner": "2", "ScoreString": "6-1,6-0",
                    "ResultString": "I. Oz d D. Semenistaja 6-1,6-0",
                },
                {
                    "MatchID": "LIVE1", "MatchState": "P", "DrawMatchType": "S",
                    "MatchTimeStamp": "2026-12-06T16:00:00+00:00",
                    "PlayerNameFirstA": "Live", "PlayerNameLastA": "Player",
                    "PlayerNameFirstB": "Other", "PlayerNameLastB": "Player",
                    "Winner": "", "ScoreString": "6-4",
                },
                {
                    "MatchID": "DBL1", "MatchState": "F", "DrawMatchType": "D",
                    "MatchTimeStamp": "2026-12-06T16:00:00+00:00",
                    "PlayerNameFirstA": "Doubles", "PlayerNameLastA": "Player",
                    "PlayerNameFirstB": "Other", "PlayerNameLastB": "Player",
                    "Winner": "2", "ScoreString": "6-4,6-4",
                },
            ]
        }

        def fake_fetch(url, origin=None):
            return json.dumps(tournaments if "/matches?" not in url else matches)

        fetch_mock.side_effect = fake_fetch
        results = fetch_wta_results(date(2026, 12, 6), date(2026, 12, 6))
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["winner_side"], "A")
        self.assertEqual(results[0]["player_a"], "Ipek Oz")
        self.assertEqual(results[0]["source_match_id"], "WTA:1118:2026:LS001")
        self.assertEqual((results[0]["set_score_a"], results[0]["set_score_b"]), (2, 0))


    def test_abbreviated_official_names_orient_winner_to_full_prediction_names(self):
        prediction = {
            "player_a": "Demin Yaroslav",
            "player_b": "Purcell Max",
        }
        official = {
            "player_a": "Y.Demin",
            "player_b": "M.Purcell",
            "winner_side": "B",
            "result_type": "regular",
        }
        oriented = _oriented_result(prediction, official)
        self.assertEqual(oriented["winner_side"], "B")
        self.assertEqual(oriented["winner_name"], "Purcell Max")

    def test_abbreviated_official_names_flip_winner_when_pair_is_reversed(self):
        prediction = {
            "player_a": "Demin Yaroslav",
            "player_b": "Purcell Max",
        }
        official = {
            "player_a": "M.Purcell",
            "player_b": "Y.Demin",
            "winner_side": "A",
            "result_type": "regular",
        }
        oriented = _oriented_result(prediction, official)
        self.assertEqual(oriented["winner_side"], "B")
        self.assertEqual(oriented["winner_name"], "Purcell Max")

    def test_same_surname_and_same_initial_ambiguity_fails_closed_during_winner_orientation(self):
        prediction = {
            "player_a": "John Smith",
            "player_b": "James Smith",
        }
        official = {
            "player_a": "J.Smith",
            "player_b": "J.Smith",
            "winner_side": "A",
            "result_type": "regular",
        }
        oriented = _oriented_result(prediction, official)
        self.assertIsNone(oriented["winner_side"])
        self.assertIsNone(oriented["winner_name"])

    def test_wrong_given_name_initial_does_not_match_shared_surname(self):
        prediction = {
            "kickoff_utc": datetime(2026, 12, 10, 12, 0),
            "player_a": "John Smith",
            "player_b": "Mike Jones",
        }
        official = [{
            "tour": "ATP",
            "match_date": date(2026, 12, 10),
            "player_a": "M.Smith",
            "player_b": "J.Jones",
            "source": "TDI",
            "source_match_id": "TDI:wrong-initial",
        }]
        self.assertEqual(find_match_candidates(prediction, official), [])

    def test_tdi_single_initial_matches_multigiven_name_only_in_source_context(self):
        prediction = {
            "kickoff_utc": datetime(2026, 12, 10, 12, 0),
            "player_a": "Juan Sebastian Gomez",
            "player_b": "Pavel Lagutin",
        }
        tdi_result = {
            "tour": "ATP",
            "match_date": date(2026, 12, 10),
            "player_a": "J.Gomez",
            "player_b": "P.Lagutin",
            "winner_side": "A",
            "result_type": "regular",
            "source": "TDI",
            "source_match_id": "TDI:jgomez-lagutin",
        }
        self.assertEqual(len(find_match_candidates(prediction, [tdi_result])), 1)
        self.assertTrue(_oriented_result(prediction, tdi_result)["_orientation_valid"])

        tns_result = {**tdi_result, "source": "TNS", "source_match_id": "TNS:jgomez-lagutin"}
        self.assertEqual(find_match_candidates(prediction, [tns_result]), [])

    def test_generic_tour_label_does_not_block_unique_next_gen_player_pair(self):
        prediction = {
            "kickoff_utc": datetime(2026, 12, 10, 12, 0),
            "tourney_name": "ATP",
            "player_a": "Cina Federico",
            "player_b": "Schwaerzler Joel",
        }
        official = [{
            "tour": "ATP",
            "match_date": date(2026, 12, 10),
            "player_a": "F.Cina",
            "player_b": "J.Schwaerzler",
            "tournament": "Next Gen ATP Finals",
            "tournament_slug": "jeddah",
        }]
        self.assertEqual(len(find_match_candidates(prediction, official)), 1)

    def test_generic_tour_label_still_requires_unique_player_pair(self):
        prediction = {
            "kickoff_utc": datetime(2026, 12, 10, 12, 0),
            "tourney_name": "ATP",
            "player_a": "Cina Federico",
            "player_b": "Schwaerzler Joel",
        }
        official = [
            {
                "tour": "ATP", "match_date": date(2026, 12, 10),
                "player_a": "F.Cina", "player_b": "J.Schwaerzler",
                "tournament": "Next Gen ATP Finals", "tournament_slug": "jeddah",
            },
            {
                "tour": "ATP", "match_date": date(2026, 12, 10),
                "player_a": "F.Cina", "player_b": "J.Schwaerzler",
                "tournament": "Another event", "tournament_slug": "another-city",
            },
        ]
        self.assertEqual(len(find_match_candidates(prediction, official)), 2)


if __name__ == "__main__":
    unittest.main()
