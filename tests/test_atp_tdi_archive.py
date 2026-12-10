import unittest
from datetime import date
from scripts.archive_atp_results_tdi import (
    parse_date, parse_detail, parse_detail_diagnostic, discover_urls,
)


class TDIArchiveParserTests(unittest.TestCase):
    def test_parse_english_and_polish_dates(self):
        self.assertEqual(parse_date("09 Dec 2026"), date(2026, 12, 9))
        self.assertEqual(parse_date("9 gru 2026"), date(2026, 12, 9))
        self.assertEqual(parse_date("09/12/2026"), date(2026, 12, 9))

    def test_parse_match_and_preserve_point_table(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Warsaw, Poland</p>
          <h1>Player A vs Player B | 2026#2801#MS012</h1>
          <span class="w-full truncate text-lg">Player A</span>
          <span class="w-full truncate text-lg">Player B</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div><div><span class="text-center tabular-nums">6</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">4</span></div><div><span class="text-center tabular-nums">4</span></div></div>
          <table><tr><th>Serve</th><th>Outcome</th><th>Last Shot</th><th>Rally Length</th></tr><tr><td>A</td><td>Winner</td><td>Forehand</td><td>3</td></tr></table>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000001", "now")
        self.assertIsNotNone(row)
        self.assertEqual(row["match_date"], "2026-12-09")
        self.assertEqual(row["winner"], "Player A")
        self.assertEqual(row["result_type"], "regular")
        self.assertIn("Sample Open", row["tournament"])
        self.assertNotEqual(row["point_by_point_json"], "[]")

    def test_retirement_one_set_all(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Warsaw, Poland. Retirement</p>
          <h1>A Player vs B Player</h1>
          <span class="w-full truncate text-lg">A Player</span><span class="w-full truncate text-lg">B Player</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">4</span></div></div>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000002", "now")
        self.assertEqual(row["result_type"], "retirement")

    def test_diagnostic_reason_when_players_missing(self):
        html = "<html><body><p>Completed on 09 Dec 2026</p></body></html>"
        row, reason = parse_detail_diagnostic(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000003", "now")
        self.assertIsNone(row)
        self.assertEqual(reason, "players_not_found")
