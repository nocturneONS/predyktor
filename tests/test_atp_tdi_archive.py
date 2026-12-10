import unittest
from datetime import date

from scripts.archive_atp_results_tdi import parse_date, parse_detail


class TDIArchiveParserTests(unittest.TestCase):
    def test_parse_english_and_polish_dates(self):
        self.assertEqual(parse_date("9 Dec 2026"), date(2026, 12, 9))
        self.assertEqual(parse_date("9 gru 2026"), date(2026, 12, 9))
        self.assertEqual(parse_date("09/12/2026"), date(2026, 12, 9))

    def test_parse_match_and_preserve_point_table(self):
        html = """
        <html><body>
          <h1>Player One vs Player Two | 2026#2801#MS012</h1>
          <p>Completed on 9 Dec 2026 at Bangkok Open 3 in Nonthaburi, Thailand</p>
          <span class="w-full truncate text-lg">Player One</span>
          <span class="w-full truncate text-lg">Player Two</span>
          <div class="grid gap-0">
            <div><span class="tabular-nums text-center">6</span></div>
            <div><span class="tabular-nums text-center">6</span></div>
          </div>
          <div class="grid gap-0">
            <div><span class="tabular-nums text-center">4</span></div>
            <div><span class="tabular-nums text-center">4</span></div>
          </div>
          <table>
            <tr><th>#</th><th>Score</th><th>Winner</th><th>Serve</th><th>Outcome</th><th>Last Shot Type</th><th>Rally Length</th></tr>
            <tr><td>1</td><td>15:0</td><td>Player One</td><td>1st Serve</td><td>Winner</td><td>Forehand</td><td>4</td></tr>
          </table>
          <table><tr><th>Metric</th><th>Player One</th><th>Player Two</th></tr>
            <tr><td>Aces</td><td>4</td><td>2</td></tr></table>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000001", "2026-12-10T10:00:00+01:00")
        self.assertIsNotNone(row)
        self.assertEqual(row["match_date"], "2026-12-09")
        self.assertEqual(row["winner"], "Player One")
        self.assertEqual(row["score"], "6-4 6-4")
        self.assertIn("Aces", row["stats_json"])
        self.assertIn("Rally Length", row["point_by_point_json"])


if __name__ == "__main__":
    unittest.main()
