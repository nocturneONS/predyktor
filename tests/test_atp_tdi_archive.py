import unittest
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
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
          <span class="w-full truncate text-lg">A. Alpha</span>
          <span class="w-full truncate text-lg">B. Bravo</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div><div><span class="text-center tabular-nums">6</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">4</span></div><div><span class="text-center tabular-nums">4</span></div></div>
          <table><tr><th>Winner</th><th>Serve</th><th>Outcome</th><th>Last Shot</th><th>Rally Length</th></tr><tr><td>Alpha</td><td>A</td><td>Winner</td><td>Forehand</td><td>3</td></tr></table>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000001", "now")
        self.assertIsNotNone(row)
        self.assertEqual(row["match_date"], "2026-12-09")
        self.assertEqual(row["winner"], "A. Alpha")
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

    def test_incomplete_final_set_is_retirement_not_regular(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Warsaw, Poland</p>
          <h1>Player A vs Player B | 2026#2801#MS012</h1>
          <span class="w-full truncate text-lg">A. Alpha</span>
          <span class="w-full truncate text-lg">B. Bravo</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div><div><span class="text-center tabular-nums">3</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">3</span></div><div><span class="text-center tabular-nums">1</span></div></div>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000004", "now")
        self.assertEqual(row["score"], "6-3 3-1")
        self.assertEqual(row["result_type"], "retirement")

    def test_completed_three_set_match_is_regular(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Warsaw, Poland</p>
          <h1>Player A vs Player B | 2026#2801#MS012</h1>
          <span class="w-full truncate text-lg">Player A</span>
          <span class="w-full truncate text-lg">Player B</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div><div><span class="text-center tabular-nums">3</span></div><div><span class="text-center tabular-nums">3</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">3</span></div><div><span class="text-center tabular-nums">5</span></div><div><span class="text-center tabular-nums">6</span></div></div>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000005", "now")
        self.assertEqual(row["score"], "6-3 3-5 3-6")
        self.assertEqual(row["result_type"], "regular")


    def test_next_gen_uses_four_game_set_scoring_and_classifies_tour(self):
        from scripts.archive_atp_results_tdi import _classify_tour
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Next Gen ATP Finals in Reggio Calabria, Italy</p>
          <h1>Player A vs Player B</h1>
          <span class="w-full truncate text-lg">Player A</span>
          <span class="w-full truncate text-lg">Player B</span>
          <div class="grid gap-0">
            <div><span class="text-center tabular-nums">2</span></div>
            <div><span class="text-center tabular-nums">2</span></div>
            <div><span class="text-center tabular-nums">4</span></div>
            <div><span class="text-center tabular-nums">4</span></div>
            <div><span class="text-center tabular-nums">4</span></div>
          </div>
          <div class="grid gap-0">
            <div><span class="text-center tabular-nums">4</span></div>
            <div><span class="text-center tabular-nums">4</span></div>
            <div><span class="text-center tabular-nums">1</span></div>
            <div><span class="text-center tabular-nums">3</span></div>
            <div><span class="text-center tabular-nums">3</span></div>
          </div>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000008", "now")
        self.assertEqual(row["tour"], "ATP")
        self.assertEqual(row["score"], "2-4 2-4 4-1 4-3 4-3")
        self.assertEqual(row["sets_a"], 3)
        self.assertEqual(row["sets_b"], 2)
        self.assertEqual(row["winner"], "Player A")
        self.assertEqual(_classify_tour("Bangkok Open 3"), "Challenger")
        self.assertEqual(_classify_tour("Unmapped event"), "Unknown")

    def test_duration_from_first_and_last_point_times_and_filter_doubles(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Warsaw, Poland</p>
          <h1>Player A vs Player B | 2026#2801#MS012</h1>
          <span class="w-full truncate text-lg">A. Alpha</span>
          <span class="w-full truncate text-lg">B. Bravo</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div><div><span class="text-center tabular-nums">3</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">4</span></div><div><span class="text-center tabular-nums">6</span></div></div>
          <table>
            <tr><th>#</th><th>Winner</th><th>Serve</th><th>Outcome</th><th>Last Shot Type</th><th>Rally Length</th><th>Time</th></tr>
            <tr><td>1</td><td>Alpha</td><td>1st Serve</td><td>Winner</td><td>Forehand</td><td>3</td><td>3:00:00 PM</td></tr>
            <tr><td>2</td><td>Bravo</td><td>1st Serve</td><td>Error Out</td><td>Backhand</td><td>2</td><td>4:15:30 PM</td></tr>
          </table>
          <table>
            <tr><th>#</th><th>Winner</th><th>Serve</th><th>Outcome</th><th>Last Shot Type</th><th>Rally Length</th><th>Time</th></tr>
            <tr><td>1</td><td>Other Player</td><td>1st Serve</td><td>Winner</td><td>Forehand</td><td>3</td><td>4:16:00 PM</td></tr>
          </table>
        </body></html>
        """
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000006", "now")
        # The HTML contains one game's points, not the full match timeline.
        self.assertEqual(row["duration"], "")
        self.assertEqual(row["point_by_point_json"].count('"rows"'), 1)


    def test_duration_uses_all_points_from_next_flight_payload(self):
        import json
        from scripts.archive_atp_results_tdi import _duration_from_flight_points
        flight = json.dumps({
            "details": [
                {"id": "point-1", "time": "2026-12-09T04:37:59+00:00"},
                {"id": "point-2", "time": "2026-12-09T04:47:59+00:00"},
                {"id": "point-3", "time": "2026-12-09T04:57:59+00:00"},
                {"id": "point-4", "time": "2026-12-09T05:07:59+00:00"},
                {"id": "point-5", "time": "2026-12-09T05:17:59+00:00"},
                {"id": "point-6", "time": "2026-12-09T05:27:59+00:00"},
                {"id": "point-7", "time": "2026-12-09T05:37:59+00:00"},
                {"id": "point-8", "time": "2026-12-09T05:47:59+00:00"},
                {"id": "point-9", "time": "2026-12-09T05:57:59+00:00"},
                {"id": "point-10", "time": "2026-12-09T06:07:59+00:00"},
                {"id": "point-11", "time": "2026-12-09T06:17:59+00:00"},
                {"id": "point-12", "time": "2026-12-09T06:27:59+00:00"},
                {"id": "point-13", "time": "2026-12-09T06:35:22+00:00"}
            ]
        })
        html = f"""
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Warsaw, Poland</p>
          <h1>Player A vs Player B</h1>
          <span class="w-full truncate text-lg">Player A</span>
          <span class="w-full truncate text-lg">Player B</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">4</span></div></div>
          <script>self.__next_f.push([1,{json.dumps(flight)}])</script>
        </body></html>
        """
        self.assertEqual(_duration_from_flight_points(html), "117.23")
        row = parse_detail(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000009", "now")
        self.assertEqual(row["duration"], "117.23")
    def test_walkover_marker_identifies_awarded_winner_without_score(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 00:05 at La Paz Open in La Paz, Bolivia</p>
          <h1>Jarry vs De Dios</h1>
          <div><span class="w-full truncate text-lg text-muted-foreground">N.Jarry</span></div>
          <div><span class="w-full truncate text-lg font-bold">F.De Dios</span>
            <svg title="Walkover" aria-hidden="true"><path d="M1 1"></path></svg>
          </div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">0</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">0</span></div></div>
        </body></html>
        """
        row = parse_detail(
            html, "https://results.tennisdata.com/en/results/a1f901e5-70d4-4dc9-a212-9d9c1d3d4617", "now"
        )
        self.assertEqual(row["result_type"], "walkover")
        self.assertEqual(row["winner"], "F.De Dios")
        self.assertEqual(row["sets_a"], 0)
        self.assertEqual(row["sets_b"], 0)

    def test_real_tdi_desktop_score_layout_identifies_zero_zero_walkover(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 00:05 at La Paz Open in La Paz, Bolivia</p>
          <h1>Jarry vs De Dios</h1>
          <div class="hidden grid-cols-[2fr_1fr_1em_1fr_1em_1fr_2fr] items-center gap-4">
            <div class="flex h-full min-w-0 flex-col justify-center gap-2">
              <span class="w-full truncate text-lg lg:text-xl text-muted-foreground">N.Jarry</span>
            </div>
            <div class="flex grow flex-row items-center justify-center gap-8"><span>0</span></div>
            <div class="shrink-0 h-full mx-auto w-[4px]"></div>
            <div class="flex flex-col items-center gap-2"></div>
            <div class="shrink-0 h-full mx-auto w-[4px]"></div>
            <div class="flex grow flex-row items-center justify-center gap-8"><span>0</span></div>
            <div class="flex h-full flex-col gap-2">
              <span class="w-full truncate text-lg lg:text-xl font-bold">F.De Dios</span>
            </div>
          </div>
        </body></html>
        """
        row = parse_detail(
            html, "https://results.tennisdata.com/en/results/a1f901e5-70d4-4dc9-a212-9d9c1d3d4617", "now"
        )
        self.assertEqual(row["score"], "0-0")
        self.assertEqual(row["result_type"], "walkover")
        self.assertEqual(row["winner"], "F.De Dios")
        self.assertEqual(row["sets_a"], 0)
        self.assertEqual(row["sets_b"], 0)

    def test_rejects_doubles_when_team_names_use_slash(self):
        html = """
        <html><body>
          <p>Completed on 09 Dec 2026 at 14:00 at Sample Open in Bangkok, Thailand</p>
          <h1>C. Lock / A. Santillan vs Other Player / Partner | 2026#2801#MD001</h1>
          <span class="w-full truncate text-lg">C. Lock</span>
          <span class="w-full truncate text-lg">A. Santillan</span>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">6</span></div></div>
          <div class="grid gap-0"><div><span class="text-center tabular-nums">1</span></div></div>
        </body></html>
        """
        row, reason = parse_detail_diagnostic(
            html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000007", "now"
        )
        self.assertIsNone(row)
        self.assertEqual(reason, "doubles_match")

    def test_duration_uses_first_and_last_point_across_tables(self):
        from scripts.archive_atp_results_tdi import _duration_from_point_tables
        tables = [
            {"rows": [["Winner", "Time"], ["Alpha", "4:37:59 AM"]]},
            {"rows": [["Winner", "Time"], ["Bravo", "6:35:22 AM"]]},
        ]
        minutes, seconds = _duration_from_point_tables(tables)
        self.assertEqual(seconds, 7043)
        self.assertEqual(minutes, "117.23")

    def test_csv_has_separate_columns_for_each_summary_metric(self):
        from scripts.archive_atp_results_tdi import FIELDS, _csv_row
        self.assertNotIn("stats_json", FIELDS)
        self.assertIn("stat_total_points_won_a", FIELDS)
        self.assertIn("stat_total_points_won_b", FIELDS)
        self.assertNotIn("stat_total_points_won_unit", FIELDS)
        self.assertIn("stat_shots_in_attack_pct_a", FIELDS)
        self.assertIn("stat_backhand_shot_quality_a", FIELDS)
        self.assertNotIn("stat_backhand_shot_quality_0_10_a", FIELDS)
        row = _csv_row({
            "match_date": "2026-12-09",
            "_summary_stats": {
                "Total Points Won": {"player_a": 95, "player_b": 89, "unit": ""}
            }
        }, ["Total Points Won"])
        self.assertEqual(row["stat_total_points_won_a"], 95)
        self.assertEqual(row["stat_total_points_won_b"], 89)
        self.assertNotIn("stat_total_points_won_unit", row)

    def test_csv_schema_drops_unwanted_source_and_fetch_columns(self):
        from scripts.archive_atp_results_tdi import FIELDS
        self.assertIn("duration", FIELDS)
        self.assertNotIn("duration_minutes", FIELDS)
        self.assertNotIn("duration_seconds", FIELDS)
        self.assertNotIn("match_code", FIELDS)
        self.assertNotIn("point_by_point_json", FIELDS)
        self.assertNotIn("source_tables_json", FIELDS)
        self.assertNotIn("raw_page_sha256", FIELDS)
        self.assertNotIn("source", FIELDS)
        self.assertIn("source_match_id", FIELDS)  # stable TDI ID enables incremental skips
        self.assertNotIn("source_url", FIELDS)
        self.assertNotIn("fetched_at", FIELDS)

    def test_diagnostic_reason_when_players_missing(self):
        html = "<html><body><p>Completed on 09 Dec 2026</p></body></html>"
        row, reason = parse_detail_diagnostic(html, "https://results.tennisdata.com/en/results/00000000-0000-0000-0000-000000000003", "now")
        self.assertIsNone(row)
        self.assertEqual(reason, "players_not_found")


class TDISummaryExtractionTests(unittest.TestCase):
    def test_extract_summary_from_next_flight_payload(self):
        import json
        from scripts.archive_atp_results_tdi import extract_summary_stats
        payload = 'self.__next_f.push([1,' + json.dumps('b3:["$","div",null,{"children":[["$","section","Total Points Won",{"children":["$","div",null,{"children":[["$","div",null,{"children":["$","p",null,{"children":[95,""]}]}],["$","p",null,{"children":"Total Points Won"}],["$","div",null,{"children":["$","p",null,{"children":[89,""]}]}]]}]}]]}]') + '])'
        self.assertEqual(extract_summary_stats(payload)["Total Points Won"]["player_a"], 95)
        self.assertEqual(extract_summary_stats(payload)["Total Points Won"]["player_b"], 89)


class TDISummaryExtractionTests(unittest.TestCase):
    @staticmethod
    def _section(label, left, right, unit=""):
        return ["$", "section", label, {"children": ["$", "div", None, {
            "children": [
                ["$", "div", None, {"children": ["$", "p", None, {"children": [left, unit]}]}],
                ["$", "p", None, {"children": label}],
                ["$", "div", None, {"children": ["$", "p", None, {"children": [right, unit]}]}],
            ]
        }]}]

    def _html(self, sections):
        import json
        payload = "self.__next_f.push([1," + json.dumps("".join(
            json.dumps(section, separators=(",", ":")) for section in sections
        )) + "])"
        return "<html><body><script>" + payload + "</script></body></html>"

    def test_extracts_all_available_summary_metrics_and_units(self):
        from scripts.archive_atp_results_tdi import extract_summary_stats
        sections = [
            self._section("Total Points Won", 95, 89),
            self._section("Aces", 11, 7),
            self._section("Shots In Attack", 25, 26, "%"),
            self._section("Performance Rating", 7.21, 7.02),
            # Per-set duplicates must not overwrite All totals.
            self._section("Total Points Won", 19, 8),
        ]
        stats = extract_summary_stats(self._html(sections))
        self.assertEqual(len(stats), 4)
        self.assertEqual(stats["Total Points Won"]["player_a"], 95)
        self.assertEqual(stats["Total Points Won"]["player_b"], 89)
        self.assertEqual(stats["Aces"]["player_a"], 11)
        self.assertEqual(stats["Shots In Attack"]["unit"], "%")
        self.assertEqual(stats["Performance Rating (0-10)"]["player_b"], 7.02)

    def test_maps_internal_summary_ids_to_display_names(self):
        from scripts.archive_atp_results_tdi import extract_summary_stats
        sections = [
            self._section("returnGamesWon", 14, 15),
            self._section("Break Points", 4, 8),
            self._section("Forced Errors", 20, 30),
            self._section("totalErrors", 63, 61),
            self._section("Winners", 34, 26),
        ]
        stats = extract_summary_stats(self._html(sections))
        self.assertEqual(stats["Return Games Won"]["player_a"], 14)
        self.assertEqual(stats["Break Points Created"]["player_b"], 8)
        self.assertEqual(stats["Total Forced Errors"]["player_a"], 20)
        self.assertEqual(stats["Total Errors"]["player_b"], 61)
        self.assertEqual(stats["Total Winners"]["player_a"], 34)


class ATPArchiveEnrichmentTests(unittest.TestCase):
    def test_player_name_mapping_supports_initials_and_both_name_orders(self):
        from scripts.archive_atp_results_tdi import player_names_match
        self.assertTrue(player_names_match("H.Hurkacz", "Hubert Hurkacz"))
        self.assertTrue(player_names_match("N.Jarry", "Jarry Nicolas"))
        self.assertTrue(player_names_match("F.De Dios", "Felipe De Dios"))
        self.assertTrue(player_names_match("J.S. Gomez", "Gomez Juan Sebastian"))
        self.assertFalse(player_names_match("K.Gomez", "Gomez Juan Sebastian"))
        self.assertFalse(player_names_match("H.Hurkacz", "Hubert Hurkaczewski"))

    def test_main_market_allowlist_excludes_set_winner_and_conditional_markets(self):
        from scripts.archive_atp_results_tdi import _is_main_winner_market
        self.assertTrue(_is_main_winner_market("sts", "259", "match_winner"))
        self.assertTrue(_is_main_winner_market("efortuna", "ufo:mtyp:0x-01", "match_winner"))
        self.assertFalse(_is_main_winner_market("efortuna", "ufo:mtyp:0x-3t", "match_winner"))
        self.assertFalse(_is_main_winner_market("betclic", "set_winner", "match_winner"))

    def test_odds_fallback_uses_priority_and_never_mixes_bookmakers(self):
        from scripts.archive_atp_results_tdi import _select_first_bookmaker_pair
        event = {
            "player_a": "Jarry Nicolas",
            "player_b": "Felipe De Dios",
            "rows": [
                # STS has an incomplete pair, so it must be skipped.
                {"provider": "sts", "market_id": "sts-1", "market_type_id": "259",
                 "approved_market_kind": "match_winner", "approved_selection": True,
                 "display_status": "1", "outcome_name": "Jarry Nicolas", "first_odds": 1.70},
                # eFortuna has a complete main-market pair.
                {"provider": "efortuna", "market_id": "ef-1", "market_type_id": "ufo:mtyp:0x-01",
                 "approved_market_kind": "match_winner", "approved_selection": True,
                 "display_status": "OPEN", "outcome_name": "1",
                 "outcome_payload": {"longName": "Jarry N."}, "first_odds": 1.80},
                {"provider": "efortuna", "market_id": "ef-1", "market_type_id": "ufo:mtyp:0x-01",
                 "approved_market_kind": "match_winner", "approved_selection": True,
                 "display_status": "OPEN", "outcome_name": "2",
                 "outcome_payload": {"longName": "De Dios F."}, "first_odds": 2.05},
                # A complete lower-priority market must not override eFortuna.
                {"provider": "superbet", "market_id": "sb-1", "market_type_id": "521",
                 "approved_market_kind": "match_winner", "approved_selection": True,
                 "display_status": "1", "outcome_name": "Jarry Nicolas wygra",
                 "first_odds": 1.75},
                {"provider": "superbet", "market_id": "sb-1", "market_type_id": "521",
                 "approved_market_kind": "match_winner", "approved_selection": True,
                 "display_status": "1", "outcome_name": "Felipe De Dios wygra",
                 "first_odds": 2.10},
            ],
        }
        selected = _select_first_bookmaker_pair(event)
        self.assertEqual(selected, {"bookmaker": "efortuna", "odds_a": 1.80, "odds_b": 2.05})

    def test_enrichment_maps_winner_loser_odds_and_mto_flags(self):
        from scripts.archive_atp_results_tdi import enrich_archive_rows
        match_day = datetime.now(ZoneInfo("Europe/Warsaw")).date() - timedelta(days=1)
        rows = [{
            "match_date": match_day.isoformat(),
            "tournament": "La Paz Open",
            "player_a": "N.Jarry",
            "player_b": "F.De Dios",
            "winner": "F.De Dios",
        }]
        db_rows = [
            {"event_id": "event-1", "event_date": match_day,
             "tournament_name": "La Paz Challenger", "player_a": "Jarry Nicolas",
             "player_b": "Felipe De Dios", "provider": "sts", "market_id": "market-1",
             "market_type_id": "259", "approved_market_kind": "match_winner",
             "outcome_name": "Jarry Nicolas", "approved_selection": True,
             "display_status": "1", "first_odds": 1.75},
            {"event_id": "event-1", "event_date": match_day,
             "tournament_name": "La Paz Challenger", "player_a": "Jarry Nicolas",
             "player_b": "Felipe De Dios", "provider": "sts", "market_id": "market-1",
             "market_type_id": "259", "approved_market_kind": "match_winner",
             "outcome_name": "Felipe De Dios", "approved_selection": True,
             "display_status": "1", "first_odds": 2.10},
        ]
        stats = enrich_archive_rows(rows, db_rows, [("F. De Dios", match_day)])
        self.assertEqual(rows[0]["winner_odds"], 2.10)
        self.assertEqual(rows[0]["loser_odds"], 1.75)
        self.assertEqual(rows[0]["winner_mto"], 1)
        self.assertEqual(rows[0]["loser_mto"], 0)
        self.assertEqual(stats["odds_pairs"], 1)

    def test_mto_parser_reads_flagrow_player_and_iso_date(self):
        from scripts.archive_atp_results_tdi import _MtoPageParser, _parse_mto_date
        html = """
        <div class="flagrow">
          <div class="player"><b>H.Hurkacz</b></div>
          <div class="meta">2026-12-09 ATP Challenger event</div>
        </div>
        """
        parser = _MtoPageParser()
        parser.feed(html)
        self.assertEqual(parser.rows, [("H.Hurkacz", "2026-12-09 ATP Challenger event")])
        self.assertEqual(_parse_mto_date("2026-12-09"), date(2026, 12, 9))

    def test_new_enrichment_columns_are_in_csv_schema(self):
        from scripts.archive_atp_results_tdi import FIELDS
        for column in ("winner_odds", "loser_odds", "winner_mto", "loser_mto"):
            self.assertIn(column, FIELDS)

    def test_reversed_tdi_player_order_keeps_winner_and_loser_odds_correct(self):
        from scripts.archive_atp_results_tdi import enrich_archive_rows
        match_day = date(2026, 12, 9)
        rows = [{
            "match_date": match_day.isoformat(),
            "tournament": "La Paz Open",
            "player_a": "F.De Dios",
            "player_b": "N.Jarry",
            "winner": "F.De Dios",
        }]
        db_rows = [
            {"event_id": "event-reversed", "event_date": match_day,
             "tournament_name": "La Paz Challenger", "player_a": "Jarry Nicolas",
             "player_b": "Felipe De Dios", "provider": "sts", "market_id": "market-reversed",
             "market_type_id": "259", "approved_market_kind": "match_winner",
             "outcome_name": "Jarry Nicolas", "approved_selection": True,
             "display_status": "1", "first_odds": 1.75},
            {"event_id": "event-reversed", "event_date": match_day,
             "tournament_name": "La Paz Challenger", "player_a": "Jarry Nicolas",
             "player_b": "Felipe De Dios", "provider": "sts", "market_id": "market-reversed",
             "market_type_id": "259", "approved_market_kind": "match_winner",
             "outcome_name": "Felipe De Dios", "approved_selection": True,
             "display_status": "1", "first_odds": 2.10},
        ]
        enrich_archive_rows(rows, db_rows, None)
        self.assertEqual(rows[0]["winner_odds"], 2.10)
        self.assertEqual(rows[0]["loser_odds"], 1.75)



class ATPArchiveRegressionTests(unittest.TestCase):
    def test_short_tdi_initials_match_multigiven_names_and_compound_surnames(self):
        from scripts.archive_atp_results_tdi import player_names_match
        self.assertTrue(player_names_match("J.Gomez", "Gomez Juan Sebastian"))
        self.assertTrue(player_names_match("F.Gomez", "Gomez Federico Agustin"))
        self.assertTrue(player_names_match("L.Rodriguez", "Lorenzo Joaquin Rodriguez"))
        self.assertTrue(player_names_match("D.De Jonge", "Daniel De Jonge"))
        self.assertTrue(player_names_match("C.Overbeck", "Carl Emil Overbeck"))
        self.assertTrue(player_names_match("J.Osorio", "Juan Sebastian Osorio"))
        self.assertTrue(player_names_match("L.Alvarez", "Luis Carlos Alvarez Valdes"))
        self.assertTrue(player_names_match("A.Ganesan", "Adhithya Ganesan"))

    def test_neon_aliases_and_duplicate_event_ids_are_combined(self):
        from scripts.archive_atp_results_tdi import _resolve_neon_event
        match_day = date(2026, 12, 9)
        row = {
            "match_date": match_day.isoformat(),
            "tournament": "KJOBENHAVN OPEN",
            "player_a": "E.Moller",
            "player_b": "O.Wallin",
        }
        db_rows = [
            {
                "event_id": "event-betfan", "event_date": match_day,
                "tournament_name": "Copenhagen Challenger",
                "player_a": "Elmer Moller", "player_b": "Wallin Olle",
                "player_a_aliases": ["Moeller E.", "Elmer Moeller"],
                "player_b_aliases": ["Wallin O."],
                "provider": "betfan", "market_id": "bf-market",
            },
            {
                "event_id": "event-sts", "event_date": match_day,
                "tournament_name": "Kopenhaga",
                "player_a": "Elmer Moller", "player_b": "Wallin Olle",
                "player_a_aliases": ["Moeller E."],
                "player_b_aliases": ["Wallin O."],
                "provider": "sts", "market_id": "sts-market",
            },
        ]
        event = _resolve_neon_event(row, db_rows)
        self.assertIsNotNone(event)
        self.assertEqual(set(event["merged_event_ids"]), {"event-betfan", "event-sts"})
        self.assertEqual(len(event["rows"]), 2)

    def test_suspended_match_duration_excludes_long_pause(self):
        import json
        from scripts.archive_atp_results_tdi import _duration_from_flight_points
        flight = json.dumps({
            "details": [
                {"id": "p1", "time": "2026-12-09T10:00:00+00:00"},
                {"id": "p2", "time": "2026-12-09T10:02:00+00:00"},
                # Overnight rain suspension: this interval is not playing time.
                {"id": "p3", "time": "2026-12-10T08:00:00+00:00"},
                {"id": "p4", "time": "2026-12-10T08:03:00+00:00"},
            ]
        })
        html = f'<script>self.__next_f.push([1,{json.dumps(flight)}])</script>'
        self.assertEqual(_duration_from_flight_points(html), "5.00")


    def test_bookmaker_outcomes_use_neon_player_aliases(self):
        from scripts.archive_atp_results_tdi import _select_first_bookmaker_pair
        event = {
            "player_a": "Elmer Moller",
            "player_b": "Wallin Olle",
            "player_a_aliases": ["Moeller Elmer", "Moeller E."],
            "player_b_aliases": ["Olle Wallin", "Wallin O."],
            "rows": [
                {
                    "provider": "sts", "market_id": "sts-1", "market_type_id": "259",
                    "approved_market_kind": "match_winner", "approved_selection": True,
                    "display_status": "1", "outcome_name": "Moeller Elmer", "first_odds": 1.50,
                },
                {
                    "provider": "sts", "market_id": "sts-1", "market_type_id": "259",
                    "approved_market_kind": "match_winner", "approved_selection": True,
                    "display_status": "1", "outcome_name": "Wallin Olle", "first_odds": 2.40,
                },
            ],
        }
        selected = _select_first_bookmaker_pair(event)
        self.assertEqual(selected, {"bookmaker": "sts", "odds_a": 1.50, "odds_b": 2.40})


    def test_calendar_surface_codes(self):
        from scripts.archive_atp_results_tdi import _surface_code
        self.assertEqual(_surface_code("Hard", True), "IH")
        self.assertEqual(_surface_code("Hard", False), "H")
        self.assertEqual(_surface_code("Clay", False), "C")
        self.assertEqual(_surface_code("Grass", False), "G")
        self.assertEqual(_surface_code("Clay", True), "IC")
        self.assertEqual(_surface_code(None, False), "")

    def test_2027_calendar_matches_tournament_and_indoor_surface(self):
        from scripts.archive_atp_results_tdi import _resolve_calendar_surface
        row = {
            "match_date": "2027-01-27",
            "tour": "Challenger",
            "tournament": "Empire Trnava Open 2",
            "city": "Trnava",
            "country": "Slovakia",
        }
        calendar = [{
            "season": 2027, "tour": "Challenger",
            "tournament_name": "Trnava", "city": "Trnava",
            "country": "Slovakia", "surface": "Hard", "indoor": True,
            "calendar_date": date(2027, 1, 25),
        }]
        self.assertEqual(_resolve_calendar_surface(row, calendar), "IH")

    def test_calendar_surface_is_not_guessed_for_2026_matches(self):
        from scripts.archive_atp_results_tdi import _resolve_calendar_surface
        row = {
            "match_date": "2026-12-09",
            "tour": "Challenger",
            "tournament": "Trnava",
            "city": "Trnava",
            "country": "Slovakia",
        }
        calendar = [{
            "season": 2027, "tour": "Challenger",
            "tournament_name": "Trnava", "city": "Trnava",
            "country": "Slovakia", "surface": "Hard", "indoor": True,
            "calendar_date": date(2027, 1, 25),
        }]
        self.assertEqual(_resolve_calendar_surface(row, calendar), "")

    def test_ambiguous_calendar_surface_stays_blank(self):
        from scripts.archive_atp_results_tdi import _resolve_calendar_surface
        row = {
            "match_date": "2027-01-27",
            "tour": "Challenger",
            "tournament": "Trnava",
            "city": "Trnava",
            "country": "Slovakia",
        }
        calendar = [
            {"season": 2027, "tour": "Challenger", "tournament_name": "Trnava",
             "city": "Trnava", "country": "Slovakia", "surface": "Hard",
             "indoor": True, "calendar_date": date(2027, 1, 25)},
            {"season": 2027, "tour": "Challenger", "tournament_name": "Trnava",
             "city": "Trnava", "country": "Slovakia", "surface": "Clay",
             "indoor": False, "calendar_date": date(2027, 1, 25)},
        ]
        self.assertEqual(_resolve_calendar_surface(row, calendar), "")

    def test_surface_is_part_of_csv_columns(self):
        from scripts.archive_atp_results_tdi import BASE_FIELDS, FIELDS, _csv_row
        self.assertIn("surface", BASE_FIELDS)
        self.assertIn("surface", FIELDS)
        self.assertEqual(_csv_row({"surface": "IH"}, [])["surface"], "IH")


class ATPArchiveIncrementalTests(unittest.TestCase):
    def test_existing_tdi_row_is_matched_from_listing_label(self):
        from scripts.archive_atp_results_tdi import _find_existing_tdi_row
        row = {
            "match_date": "2026-12-09", "tournament": "La Paz Open",
            "player_a": "N.Jarry", "player_b": "F.De Dios",
            "stat_aces_a": "2", "stat_aces_b": "1",
        }
        link = {
            "url": "https://results.tennisdata.com/en/results/12345678-1234-1234-1234-123456789012",
            "source_match_id": "12345678-1234-1234-1234-123456789012",
            "label": "Round of 32 La Paz Open 09/12/2026 ARG N.Jarry 6 6 ESP F.De Dios 3 2",
        }
        self.assertIs(_find_existing_tdi_row(link, [row], date(2026, 12, 9)), row)

    def test_tdi_row_with_zero_stat_values_is_not_empty(self):
        from scripts.archive_atp_results_tdi import _archive_row_has_stats
        self.assertTrue(_archive_row_has_stats({"stat_aces_a": "0", "stat_aces_b": ""}))
        self.assertFalse(_archive_row_has_stats({"stat_aces_a": "", "winner": "Player"}))


    def test_ambiguous_legacy_tdi_label_is_not_skipped(self):
        from scripts.archive_atp_results_tdi import _find_existing_tdi_row
        link = {
            "source_match_id": "12345678-1234-1234-1234-123456789012",
            "label": "Round of 32 La Paz Open 09/12/2026 ARG N.Jarry 6 6 ESP F.De Dios 3 2",
        }
        rows = [
            {"match_date": "2026-12-09", "tournament": "La Paz Open",
             "player_a": "N.Jarry", "player_b": "F.De Dios", "stat_aces_a": "1"},
            {"match_date": "2026-12-09", "tournament": "La Paz Open",
             "player_a": "N.Jarry", "player_b": "F.De Dios", "stat_aces_a": "2"},
        ]
        self.assertIsNone(_find_existing_tdi_row(link, rows, date(2026, 12, 9)))


class ATPArchiveAdjacentIncrementalTests(unittest.TestCase):
    def test_adjacent_listing_date_matches_adjacent_csv_row(self):
        from scripts.archive_atp_results_tdi import _find_existing_tdi_row
        row = {
            "match_date": "2026-12-08", "tournament": "La Paz Open",
            "player_a": "N.Jarry", "player_b": "F.De Dios",
            "stat_aces_a": "1", "stat_aces_b": "2",
        }
        link = {
            "listing_date": "2026-12-08",
            "label": "Round of 32 La Paz Open 08/12/2026 ARG N.Jarry 6 6 ESP F.De Dios 3 2",
        }
        self.assertIs(_find_existing_tdi_row(link, [row], date(2026, 12, 9)), row)
