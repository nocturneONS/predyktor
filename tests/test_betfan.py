import unittest

from src.betfan import _normalize_catalog_current_odds, _event_field, _event_is_live, _event_start, _events_from_payload, _is_doubles_event, _select_markets, normalize_name


class BetfanParserTests(unittest.TestCase):
    def setUp(self):
        self.event = {
            "eventId": 43851096,
            "eventName": "Federico Agustin Gomez - Javier Barranco Cosano",
            "participants": [
                {"participantName": "Federico Agustin Gomez"},
                {"participantName": "Javier Barranco Cosano"},
            ],
            "games": [
                {"gameId": 1, "gameName": "Zwycięzca", "gameType": 6, "argument": None,
                 "outcomes": [
                     {"outcomeId": 10, "outcomeName": "Federico Agustin Gomez", "outcomeOdds": 1.38, "status": 100},
                     {"outcomeId": 11, "outcomeName": "Javier Barranco Cosano", "outcomeOdds": 2.85, "status": 100},
                 ]},
                {"gameId": 2, "gameName": "Liczba setów", "gameType": 174, "argument": 2.5,
                 "outcomes": [
                     {"outcomeId": 12, "outcomeName": "Poniżej 2.5", "outcomeOdds": 1.47, "status": 100},
                     {"outcomeId": 13, "outcomeName": "Powyżej 2.5", "outcomeOdds": 2.45, "status": 100},
                 ]},
                {"gameId": 3, "gameName": "Dokładny wynik", "gameType": 42, "argument": None,
                 "outcomes": [
                     {"outcomeId": 14, "outcomeName": "2:0", "outcomeOdds": 1.95, "status": 100},
                     {"outcomeId": 15, "outcomeName": "0:2", "outcomeOdds": 5.0, "status": 100},
                 ]},
            ],
        }
        self.prediction = {
            "player_a": "Federico Agustin Gomez", "player_b": "Javier Barranco Cosano",
            "player_a_id": "109061", "player_b_id": "9394",
            "model_favorite_side": "B", "best_of": 3,
        }

    def test_explicit_live_flag_is_detected(self):
        self.assertTrue(_event_is_live({"isLive": True}))
        self.assertTrue(_event_is_live({"isLive": "true"}))

    def test_scheduled_fixture_is_not_marked_live(self):
        self.assertFalse(_event_is_live({"isLive": False, "eventType": "1"}))

    def test_text_live_status_is_detected(self):
        self.assertTrue(_event_is_live({"eventStatus": "in-play"}))

    def test_event_start_supports_seconds_milliseconds_and_iso(self):
        from datetime import datetime, timezone
        expected = datetime(2026, 12, 3, 10, 0, tzinfo=timezone.utc)
        self.assertEqual(_event_start({"eventStart": 1796292000}), expected)
        self.assertEqual(_event_start({"eventStart": 1796292000000}), expected)
        self.assertEqual(_event_start({"eventStart": "2026-12-03T10:00:00Z"}), expected)

    def test_odds_at_or_below_one_are_not_current_prices(self):
        raw_odds = [1.0, 0.0, None, 1.01]
        current_prices = [float(value) for value in raw_odds
                          if value is not None and float(value) > 1]
        self.assertEqual(current_prices, [1.01])

    def test_catalog_odds_are_checked_after_four_decimal_rounding(self):
        self.assertIsNone(_normalize_catalog_current_odds("1.0000"))
        self.assertIsNone(_normalize_catalog_current_odds("1.00004"))
        self.assertIsNone(_normalize_catalog_current_odds("1.000049"))
        self.assertEqual(str(_normalize_catalog_current_odds("1.00005")), "1.0001")
        self.assertEqual(str(_normalize_catalog_current_odds("1.01004")), "1.0100")
        self.assertIsNone(_normalize_catalog_current_odds("not-a-price"))

    def test_category_name_is_location_label(self):
        self.assertEqual(_event_field({"categoryName": "Temuco"}, "categoryName"), "Temuco")

    def test_normalization_removes_accents_and_punctuation(self):
        self.assertEqual(normalize_name("C.Gauff"), "c gauff")
        self.assertEqual(normalize_name("García-López"), "garcia lopez")

    def test_market_selection_respects_prediction_side_not_event_order(self):
        markets = _select_markets(
            self.event,
            ["Federico Agustin Gomez", "Javier Barranco Cosano"],
            ["109061", "9394"],
            self.prediction,
        )
        self.assertEqual(markets["hera"][1]["outcomeId"], 11)
        self.assertEqual(markets["hades"][1]["outcomeId"], 13)
        self.assertEqual(markets["zeus"][1]["outcomeId"], 15)

    def test_zeus_is_not_selected_for_best_of_five(self):
        prediction = dict(self.prediction, best_of=5)
        markets = _select_markets(
            self.event,
            ["Federico Agustin Gomez", "Javier Barranco Cosano"],
            ["109061", "9394"],
            prediction,
        )
        self.assertNotIn("zeus", markets)

    def test_doubles_are_detected_by_slash(self):
        self.assertTrue(_is_doubles_event({"eventName": "Player One / Player Two", "participants": [{"participantName": "Player One"}, {"participantName": "Player Two"}]}))
        self.assertFalse(_is_doubles_event({"eventName": "Player One - Player Two", "participants": [{"participantName": "Player One"}, {"participantName": "Player Two"}]}))

    def test_category_event_envelope(self):
        rows = _events_from_payload({"data": {"events": [{"eventId": 1}, {"eventId": 2}]}})
        self.assertEqual([x["eventId"] for x in rows], [1, 2])

    def test_category_events_nested_in_unknown_wrapper(self):
        payload = {
            "code": 200,
            "isError": False,
            "data": {
                "category": {"id": 1238, "payload": {
                    "blocks": [{"content": {"fixtures": [
                        {"eventId": 43851096, "eventName": "Oceane Dodin - Mina Hodzic"},
                        {"eventId": 43851097, "eventName": "Other Match"},
                    ]}}]
                }}
            },
        }
        rows = _events_from_payload(payload)
        self.assertEqual({row["eventId"] for row in rows}, {43851096, 43851097})

    def test_category_events_deduplicated_by_event_id(self):
        event = {"eventId": 123, "eventName": "A - B"}
        rows = _events_from_payload({"data": {"primary": event, "duplicate": dict(event)}})
        self.assertEqual(len(rows), 1)


if __name__ == "__main__":
    unittest.main()
