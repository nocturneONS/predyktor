import unittest
from unittest.mock import patch

from src.efortuna import discover_fixtures, fetch_tournament_matches


class EfortunaDiscoveryTests(unittest.TestCase):
    @patch("src.efortuna._request_json", return_value={
        "tournament": {"id": "ufo:tour:0x-1wa"},
        "fixtures": [{"id": "ufo:mtch:1y9-0ri"}],
    })
    def test_tournament_matches_uses_confirmed_endpoint_and_filter(self, request):
        result = fetch_tournament_matches("ufo:tour:0x-1wa", "tomorrow")
        self.assertEqual(result["fixtures"][0]["id"], "ufo:mtch:1y9-0ri")
        self.assertIn(
            "/tournament/ufo:tour:0x-1wa/matches?timeFilter=tomorrow",
            request.call_args.args[0],
        )

    @patch("src.efortuna.fetch_tournament_matches")
    @patch("src.efortuna.fetch_tournaments")
    def test_discovery_keeps_requested_singles_match_categories(
        self, fetch_catalogue, fetch_matches
    ):
        fetch_catalogue.return_value = {
            "tournaments": [
                {
                    "id": "t1",
                    "categorySeoName": "atp-challenger",
                    "features": ["MATCHES"],
                    "filters": ["today"],
                    "seoName": "m-atp-challenger-city-singiel",
                    "name": "M-ATP Challenger City, singiel",
                },
                {
                    "id": "t2",
                    "categorySeoName": "wta-125-x",
                    "features": ["MATCHES"],
                    "filters": ["today"],
                    "seoName": "k-wta-125-city-debel",
                    "name": "K-WTA 125 City, debel",
                },
                {
                    "id": "t3",
                    "categorySeoName": "atp",
                    "features": ["OUTRIGHTS"],
                    "filters": ["all"],
                    "seoName": "m-atp-outright",
                    "name": "ATP outright",
                },
            ]
        }
        fetch_matches.return_value = {
            "fixtures": [
                {
                    "id": "f1",
                    "kind": "PREMATCH",
                    "status": "ACTIVE",
                    "hasMarkets": True,
                    "participants": [{"name": "Player A"}, {"name": "Player B"}],
                    "name": "Player A - Player B",
                }
            ]
        }

        result = discover_fixtures(time_filters=("today",))
        self.assertEqual([row["id"] for row in result["fixtures"]], ["f1"])
        self.assertEqual(fetch_matches.call_count, 1)
        self.assertEqual(result["stats"]["doubles_tournaments_skipped"], 1)

    @patch("src.efortuna.fetch_tournament_matches")
    @patch("src.efortuna.fetch_tournaments")
    def test_discovery_deduplicates_fixtures_across_filters(
        self, fetch_catalogue, fetch_matches
    ):
        fetch_catalogue.return_value = {
            "tournaments": [{
                "id": "t1",
                "categorySeoName": "atp-challenger",
                "features": ["MATCHES"],
                "filters": ["today", "tomorrow"],
                "seoName": "m-atp-challenger-city-singiel",
                "name": "M-ATP Challenger City, singiel",
            }]
        }
        fixture = {
            "id": "f1",
            "kind": "PREMATCH",
            "status": "ACTIVE",
            "hasMarkets": True,
            "participants": [{"name": "Player A"}, {"name": "Player B"}],
            "name": "Player A - Player B",
        }
        fetch_matches.return_value = {"fixtures": [fixture]}

        result = discover_fixtures(time_filters=("today", "tomorrow"))
        self.assertEqual(len(result["fixtures"]), 1)
        self.assertEqual(fetch_matches.call_count, 2)


if __name__ == "__main__":
    unittest.main()
