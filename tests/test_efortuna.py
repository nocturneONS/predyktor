import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from src.efortuna import (_market_odds, _start_datetime, _tournament_compatible, _category_family, resolve_seo_id, fetch_markets)


class EfortunaAdapterTests(unittest.TestCase):
    def test_epoch_milliseconds_are_converted_to_utc(self):
        self.assertEqual(
            _start_datetime(1796299200000),
            datetime.fromtimestamp(1796299200, tz=timezone.utc),
        )

    def test_invalid_start_is_rejected(self):
        self.assertIsNone(_start_datetime("not-a-date"))

    def test_tournament_alias_and_context_matching(self):
        self.assertTrue(_tournament_compatible("ATP French Open Men's Singles", "Roland-Garros"))
        self.assertTrue(_tournament_compatible("Australian Open", "Australian Open"))
        self.assertFalse(_tournament_compatible("Australian Open", "Roland-Garros"))

    def test_event_category_families(self):
        self.assertEqual(_category_family("atp-challenger"), "challenger")
        self.assertEqual(_category_family("WTA 125"), "wta_125")
        self.assertEqual(_category_family("ATP"), "atp")

    def test_odds_are_parsed_without_treating_missing_as_zero(self):
        self.assertEqual(_market_odds("1.24"), 1.24)
        self.assertIsNone(_market_odds(None))
        self.assertIsNone(_market_odds("suspended"))

    @patch("src.efortuna._request_json", return_value={"id": "ufo:mtch:1y8-0ko"})
    def test_seo_resolution_returns_provider_id(self, request):
        self.assertEqual(resolve_seo_id("fixture", "dodin-o-hodzic-m"), "ufo:mtch:1y8-0ko")
        self.assertIn("/fixture/dodin-o-hodzic-m/id", request.call_args.args[0])

    @patch("src.efortuna._request_json", return_value=[
        {"id": "m1", "outcomes": [{"id": "o1", "odds": 1.24}]}
    ])
    def test_markets_endpoint_returns_market_rows(self, request):
        rows = fetch_markets("ufo:mtch:1y8-0ko")
        self.assertEqual(rows[0]["id"], "m1")
        self.assertIn("/fixture/ufo:mtch:1y8-0ko/markets", request.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
