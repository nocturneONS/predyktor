import csv
import tempfile
import unittest
from datetime import date
from pathlib import Path

from src.results_archive import load_mto_alerts, load_official_results


class ResultsArchiveTests(unittest.TestCase):
    def write_csv(self, root, folder, filename, rows):
        directory = Path(root) / folder
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / filename
        fields = sorted({key for row in rows for key in row})
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields)
            writer.writeheader()
            writer.writerows(rows)
        return path

    def test_loads_atp_challenger_and_wta_as_canonical_tours(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "2026-12-09.csv", [
                {
                    "match_date": "2026-12-09", "tour": "Challenger",
                    "tournament": "Bangkok Open", "city": "Nonthaburi",
                    "player_a": "M.Bouzige", "player_b": "O.Milic",
                    "winner": "O.Milic", "score": "2-6 1-6",
                    "sets_a": "0", "sets_b": "2", "result_type": "regular",
                    "source_match_id": "tdi-1",
                },
                {
                    "match_date": "2026-12-09", "tour": "ATP",
                    "tournament": "Next Gen Finals", "city": "Jeddah",
                    "player_a": "Player One", "player_b": "Player Two",
                    "winner": "Player Two", "score": "2-4 3-4 4-2 4-1 2-4",
                    "sets_a": "2", "sets_b": "3", "result_type": "regular",
                    "source_match_id": "tdi-2",
                },
            ])
            self.write_csv(tmp, "wta-api", "2026-12-09.csv", [{
                "match_date": "2026-12-09", "tour": "WTA 125",
                "tournament": "Angers", "city": "Angers",
                "player_a": "Player A", "player_b": "Player B",
                "winner": "Player A", "score": "6-1 6-2",
                "sets_a": "2", "sets_b": "0", "result_type": "regular",
                "source_match_id": "wta-1",
            }])
            rows = load_official_results(tmp)
            self.assertEqual(len(rows), 3)
            self.assertEqual({row["tour"] for row in rows}, {"ATP", "CHALLENGER", "WTA"})
            challenger = next(row for row in rows if row["tour"] == "CHALLENGER")
            self.assertEqual(challenger["winner_side"], "B")
            self.assertEqual(challenger["source"], "TDI")
            wta = next(row for row in rows if row["tour"] == "WTA")
            self.assertEqual(wta["source"], "WTA")


    def test_unknown_tdi_tournament_labels_still_load_as_challenger(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "atp-2026.csv", [
                {
                    "match_date": "2026-12-13", "tour": "Unknown",
                    "tournament": "A-RETE PARK CHALLENGER",
                    "player_a": "C.Ilkel", "player_b": "G.Perego",
                    "winner": "G.Perego", "score": "4-6 6-7",
                    "sets_a": "0", "sets_b": "2", "result_type": "regular",
                    "source_provider": "TDI", "source_match_id": "tdi-guanzate-1",
                },
                {
                    "match_date": "2026-12-13", "tour": "Unknown",
                    "tournament": "Bangkok Open 4",
                    "player_a": "J.De Cuyper", "player_b": "R.Tabata",
                    "winner": "J.De Cuyper", "score": "7-6 6-4",
                    "sets_a": "2", "sets_b": "0", "result_type": "regular",
                    "source_provider": "TDI", "source_match_id": "tdi-bangkok-1",
                },
                {
                    "match_date": "2026-12-13", "tour": "Unknown",
                    "tournament": "Blumenau Open de Tenis",
                    "player_a": "B.Braga", "player_b": "L.Bataljin",
                    "winner": "L.Bataljin", "score": "6-7 4-6",
                    "sets_a": "0", "sets_b": "2", "result_type": "regular",
                    "source_provider": "TDI", "source_match_id": "tdi-blumenau-1",
                },
                {
                    "match_date": "2026-12-13", "tour": "Unknown",
                    "tournament": "La Paz 2 Open",
                    "player_a": "L.Sverzut Corsini", "player_b": "G.Tunas",
                    "winner": "", "score": "5-2",
                    "sets_a": "", "sets_b": "", "result_type": "retirement",
                    "source_provider": "TDI", "source_match_id": "tdi-lapaz-1",
                },
            ])
            rows = load_official_results(tmp)
            self.assertEqual(len(rows), 4)
            self.assertEqual({row["tour"] for row in rows}, {"CHALLENGER"})

    def test_tdi_tournament_classifier_recognizes_new_challenger_labels(self):
        from scripts.archive_atp_results_tdi import _classify_tour

        for tournament in (
            "A-RETE PARK CHALLENGER",
            "Bangkok Open 4",
            "Blumenau Open de Tenis",
            "La Paz 2 Open",
        ):
            with self.subTest(tournament=tournament):
                self.assertEqual(_classify_tour(tournament), "Challenger")
        self.assertEqual(_classify_tour("Next Gen ATP Finals"), "ATP")

    def test_regular_partial_final_set_is_rejected_even_with_stale_winner(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "atp-2026.csv", [{
                "match_date": "2026-12-13", "tour": "ATP",
                "tournament": "La Paz 2 Open",
                "player_a": "L.Sverzut Corsini", "player_b": "G.Tunas",
                "winner": "L.Sverzut Corsini", "score": "5-2",
                "sets_a": "1", "sets_b": "0", "result_type": "regular",
                "source_provider": "TDI", "source_match_id": "partial-set-1",
            }])
            self.assertEqual(load_official_results(tmp), [])

    def test_tdi_detects_retirement_in_first_set(self):
        from scripts.archive_atp_results_tdi import _has_incomplete_final_set

        self.assertTrue(_has_incomplete_final_set("5-2"))
        self.assertTrue(_has_incomplete_final_set("6-4 5-2"))
        self.assertFalse(_has_incomplete_final_set("6-4 6-3"))
        self.assertTrue(_has_incomplete_final_set("4-2 2-1", next_gen=True))

    def test_retirement_counts_only_completed_sets_and_keeps_tied_scores(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "2026-12-12.csv", [
                {
                    "match_date": "2026-12-12", "tour": "Challenger",
                    "player_a": "Gomez Federico", "player_b": "Villanueva Gonzalo",
                    "winner": "Villanueva Gonzalo", "score": "6-3 2-0",
                    # Deliberately bad legacy totals include the incomplete set.
                    "sets_a": "2", "sets_b": "0", "result_type": "retirement",
                },
                {
                    "match_date": "2026-12-12", "tour": "ATP",
                    "player_a": "Player A", "player_b": "Player B",
                    "winner": "Player B", "score": "6-3 3-6 1-2",
                    "sets_a": "1", "sets_b": "2", "result_type": "retirement",
                },
                {
                    "match_date": "2026-12-12", "tour": "ATP",
                    "player_a": "Player C", "player_b": "Player D",
                    "winner": "Player C", "score": "6-4 4-6 6-3 1-0",
                    "sets_a": "3", "sets_b": "1", "result_type": "retirement",
                },
            ])
            rows = load_official_results(tmp)
            self.assertEqual(
                [(row["set_score_a"], row["set_score_b"]) for row in rows],
                [(1, 0), (1, 1), (2, 1)],
            )

    def test_next_gen_retirement_counts_completed_sets_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "2026-12-12.csv", [{
                "match_date": "2026-12-12", "tour": "ATP",
                "tournament": "Next Gen ATP Finals",
                "player_a": "Player A", "player_b": "Player B",
                "winner": "Player A", "score": "4-2 2-1",
                "sets_a": "2", "sets_b": "0", "result_type": "retirement",
            }])
            rows = load_official_results(tmp)
            self.assertEqual(len(rows), 1)
            self.assertEqual((rows[0]["set_score_a"], rows[0]["set_score_b"]), (1, 0))

    def test_loads_flat_annual_archive_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for filename, tour in [("atp-2026.csv", "ATP"), ("wta-2026.csv", "WTA")]:
                path = root / filename
                with path.open("w", encoding="utf-8-sig", newline="") as handle:
                    writer = csv.DictWriter(handle, fieldnames=[
                        "match_date", "tour", "player_a", "player_b", "winner",
                        "score", "sets_a", "sets_b", "result_type", "winner_mto", "loser_mto",
                    ])
                    writer.writeheader()
                    writer.writerow({
                        "match_date": "2026-12-09", "tour": tour,
                        "player_a": "Player A", "player_b": "Player B",
                        "winner": "Player A", "score": "6-4 6-3",
                        "sets_a": "2", "sets_b": "0", "result_type": "regular",
                        "winner_mto": "1", "loser_mto": "0",
                    })
            rows = load_official_results(root)
            self.assertEqual(len(rows), 2)
            self.assertEqual({row["tour"] for row in rows}, {"ATP", "WTA"})
            self.assertEqual(load_mto_alerts(root, today=date(2026, 12, 10)), {"Player A": 1})

    def test_filters_by_match_date_and_rejects_regular_without_winner(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "2026-12-08.csv", [
                {
                    "match_date": "2026-12-08", "tour": "ATP",
                    "player_a": "Player A", "player_b": "Player B",
                    "winner": "", "score": "", "sets_a": "", "sets_b": "",
                    "result_type": "regular",
                },
            ])
            self.assertEqual(load_official_results(tmp), [])
            self.assertEqual(load_official_results(tmp, start_date=date(2026, 12, 9)), [])

    def test_mto_flags_are_read_from_csv_and_latest_date_wins(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tdi", "2026-12-08.csv", [{
                "match_date": "2026-12-08", "tour": "ATP",
                "player_a": "Player A", "player_b": "Player B",
                "winner": "Player A", "winner_mto": "1", "loser_mto": "0",
            }])
            self.write_csv(tmp, "wta-api", "2026-12-09.csv", [{
                "match_date": "2026-12-09", "tour": "WTA",
                "player_a": "Player C", "player_b": "Player D",
                "winner": "Player D", "winner_mto": "0", "loser_mto": "1",
            }])
            self.assertEqual(
                load_mto_alerts(tmp, today=date(2026, 12, 10)),
                {"Player A": 2, "Player C": 1},
            )


    def test_tdi_matches_abbreviated_and_reordered_player_names_without_city_slug(self):
        from datetime import datetime, timezone
        from src.settlement import find_match_candidates, _oriented_result

        prediction = {
            "kickoff_utc": datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc),
            "player_a": "Oriol Roca Batalla",
            "player_b": "Alvaro Guillen Meza",
            "tourney_name": "Rio de Janeiro Challenger",
        }
        official = {
            "tour": "CHALLENGER",
            "match_date": date(2026, 12, 11),
            "player_a": "O.Roca Batalla",
            "player_b": "A.Guillen Meza",
            "winner_side": "A",
            "winner_name": "O.Roca Batalla",
            "result_type": "regular",
            "source": "TDI",
            "source_match_id": "TDI:roca-guillen",
            "tournament": "Corcovado Tennis Open",
            "tournament_slug": None,
        }
        candidates = find_match_candidates(prediction, [official])
        self.assertEqual(len(candidates), 1)
        oriented = _oriented_result(prediction, candidates[0])
        self.assertEqual(oriented["winner_side"], "A")

    def test_tns_exact_player_pair_can_match_adjacent_calendar_date(self):
        from datetime import datetime, timezone
        from src.settlement import find_match_candidates

        prediction = {
            "kickoff_utc": datetime(2026, 12, 6, 16, 30, tzinfo=timezone.utc),
            "player_a": "Fermin Tenti",
            "player_b": "Tsz Fu Wong",
            "tourney_name": "Rio de Janeiro Challenger",
        }
        official = {
            "tour": "CHALLENGER",
            "match_date": date(2026, 12, 7),
            "player_a": "Fermin Tenti",
            "player_b": "Wong Tsz Fu",
            "winner_side": "A",
            "winner_name": "Fermin Tenti",
            "result_type": "regular",
            "source": "TNS",
            "source_match_id": "TNS:fermin-wong",
            "tournament": "Rio de Janeiro",
        }
        self.assertEqual(len(find_match_candidates(prediction, [official])), 1)

    def test_exact_player_pair_matches_within_three_day_postponement_window(self):
        from datetime import datetime, timezone
        from src.settlement import find_match_candidates

        prediction = {
            "kickoff_utc": datetime(2026, 12, 6, 16, 30, tzinfo=timezone.utc),
            "player_a": "Fermin Tenti",
            "player_b": "Tsz Fu Wong",
            "tourney_name": "Rio de Janeiro Challenger",
        }
        postponed = {
            "tour": "CHALLENGER", "match_date": date(2026, 12, 9),
            "player_a": "Fermin Tenti", "player_b": "Wong Tsz Fu",
            "winner_side": "A", "result_type": "regular", "source": "TNS",
            "source_match_id": "TNS:fermin-wong-postponed",
        }
        wrong_pair = {**postponed, "match_date": date(2026, 12, 6),
                      "player_b": "Another Player"}
        outside_window = {**postponed, "match_date": date(2026, 12, 10)}

        self.assertEqual(find_match_candidates(prediction, [postponed]), [postponed])
        self.assertEqual(find_match_candidates(prediction, [wrong_pair]), [])
        self.assertEqual(find_match_candidates(prediction, [outside_window]), [])

    def test_adjacent_day_tns_candidates_remain_ambiguous_and_fail_closed(self):
        from datetime import datetime, timezone
        from src.settlement import find_match_candidates

        prediction = {
            "kickoff_utc": datetime(2026, 12, 6, 16, 30, tzinfo=timezone.utc),
            "player_a": "Fermin Tenti",
            "player_b": "Tsz Fu Wong",
        }
        first = {
            "tour": "CHALLENGER", "match_date": date(2026, 12, 6),
            "player_a": "Fermin Tenti", "player_b": "Tsz Fu Wong",
            "winner_side": "A", "result_type": "regular", "source": "TNS",
            "source_match_id": "TNS:fermin-wong-day-1",
        }
        second = {**first, "match_date": date(2026, 12, 7),
                  "source_match_id": "TNS:fermin-wong-day-2"}
        self.assertEqual(len(find_match_candidates(prediction, [first, second])), 2)

    def test_tdi_reordered_tokens_match_but_ambiguous_pairs_fail_closed(self):
        from datetime import datetime, timezone
        from src.settlement import find_match_candidates

        prediction = {
            "kickoff_utc": datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc),
            "player_a": "Storck Franca Leonardo",
            "player_b": "Rodriguez Joaquin Lorenzo",
            "tourney_name": "Rio de Janeiro Challenger",
        }
        first = {
            "tour": "CHALLENGER", "match_date": date(2026, 12, 11),
            "player_a": "Leonardo Franca Storck", "player_b": "Joaquin Lorenzo Rodriguez",
            "winner_side": "A", "result_type": "regular", "source": "TDI",
            "tournament": "Corcovado Tennis Open",
        }
        self.assertEqual(len(find_match_candidates(prediction, [first])), 1)
        self.assertEqual(len(find_match_candidates(prediction, [first, dict(first)])), 2)

    def test_primary_tdi_result_wins_over_duplicate_tns_fallback(self):
        from datetime import datetime, timezone
        from src.settlement import find_match_candidates

        prediction = {
            "kickoff_utc": datetime(2026, 12, 12, 18, 0, tzinfo=timezone.utc),
            "player_a": "Landaluce Martin",
            "player_b": "Sakamoto Rei",
            "tourney_name": "ATP",
        }
        tdi = {
            "tour": "ATP", "match_date": date(2026, 12, 12),
            "player_a": "M.Landaluce", "player_b": "R.Sakamoto",
            "winner_side": "A", "score_raw": "4-0 3-4 4-2 4-3",
            "result_type": "regular", "source": "TDI",
            "source_match_id": "TDI:landaluce-sakamoto",
        }
        tns = {
            "tour": "ATP", "match_date": date(2026, 12, 12),
            "player_a": "Martin Landaluce", "player_b": "Rei Sakamoto",
            "winner_side": "A", "score_raw": "4-0 3-4(4-7) 4-2 4-3(7-4)",
            "result_type": "regular", "source": "TNS",
            "source_match_id": "TNS:landaluce-sakamoto",
        }
        candidates = find_match_candidates(prediction, [tdi, tns])
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["source"], "TDI")

    def test_next_gen_format_comes_from_official_tournament_label(self):
        from datetime import date, datetime, timezone
        from src.settlement import _apply_official_result

        prediction = {
            "id": 1001,
            "kickoff_utc": datetime(2026, 12, 12, 18, 0, tzinfo=timezone.utc),
            "player_a": "Martin Landaluce",
            "player_b": "Rei Sakamoto",
            "tourney_name": "ATP",
            "best_of": 3,
            "model_favorite_side": "A",
            "market_favorite_side": "A",
        }
        official = {
            "match_date": date(2026, 12, 12),
            "player_a": "Martin Landaluce",
            "player_b": "Rei Sakamoto",
            "winner_side": "A",
            "winner_name": "Martin Landaluce",
            "set_score_a": 3,
            "set_score_b": 1,
            "score_raw": "4-0 3-4(4-7) 4-2 4-3(7-4)",
            "result_type": "regular",
            "tournament": "Next Gen ATP Finals",
            "source": "TNS",
            "source_match_id": "TNS:next-gen-fixture",
            "source_status": "final",
        }
        class Cursor:
            rowcount = 1
            def __init__(self): self.executions = []
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def execute(self, query, params=None): self.executions.append((query,params))
        class Connection:
            def __init__(self): self.cursors=[]
            def cursor(self):
                c=Cursor(); self.cursors.append(c); return c
        conn=Connection()
        status=_apply_official_result(conn,prediction,official)
        self.assertEqual(status,"settled")
        update_params = conn.cursors[0].executions[0][1]
        self.assertEqual(update_params[0],"settled")
        self.assertEqual(update_params[1],date(2026,12,12))
        self.assertEqual(update_params[6],1)

    def test_reverse_player_order_flips_winner_and_set_scores(self):
        from datetime import date, datetime, timezone
        from src.settlement import _oriented_result

        prediction = {
            "kickoff_utc": datetime(2026, 12, 12, 12, tzinfo=timezone.utc),
            "player_a": "Maxted Lui", "player_b": "Wiskandt Max",
        }
        official = {
            "match_date": date(2026, 12, 12),
            "player_a": "Max Wiskandt", "player_b": "Lui Maxted",
            "winner_side": "A", "winner_name": "Max Wiskandt",
            "set_score_a": 2, "set_score_b": 0,
            "score_raw": "6-3 6-2", "result_type": "regular",
        }
        oriented = _oriented_result(prediction, official)
        self.assertTrue(oriented["_orientation_valid"])
        self.assertEqual(oriented["winner_side"], "B")
        self.assertEqual((oriented["set_score_a"], oriented["set_score_b"]), (0, 2))
        self.assertEqual(oriented["score_raw"], "3-6 2-6")

    def test_regular_result_with_conflicting_winner_and_score_fails_closed(self):
        from datetime import date, datetime, timezone
        from src.settlement import _oriented_result

        prediction = {
            "kickoff_utc": datetime(2026, 12, 12, 12, tzinfo=timezone.utc),
            "player_a": "Maxted Lui", "player_b": "Wiskandt Max",
        }
        official = {
            "match_date": date(2026, 12, 12),
            "player_a": "Lui Maxted", "player_b": "Max Wiskandt",
            "winner_side": "A", "set_score_a": 0, "set_score_b": 2,
            "score_raw": "6-3 6-2", "result_type": "regular",
        }
        oriented = _oriented_result(prediction, official)
        self.assertFalse(oriented["_orientation_valid"])
        self.assertIsNone(oriented["winner_side"])

    def test_mark_finished_updates_only_status_without_persisting_result_payload(self):
        from datetime import datetime, timezone
        from src.results_archive import mark_finished_events_from_archive

        event = {
            "id": "event-1",
            "kickoff_utc": datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc),
            "tournament_name": "Nonthaburi Challenger",
            "tourney_name": "Nonthaburi Challenger",
            "competition_label": "ATP Challenger",
            "status": "scheduled",
            "player_a": "Alex Smith",
            "player_b": "Ben Jones",
        }
        class Cursor:
            rowcount = 1
            def __init__(self, connection):
                self.connection = connection
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def execute(self, query, params=None):
                self.connection.queries.append(query)
                self.connection.params.append(params)
            def fetchall(self):
                return [event]
        class Connection:
            def __init__(self):
                self.queries = []
                self.params = []
                self.commits = 0
            def cursor(self): return Cursor(self)
            def commit(self): self.commits += 1

        conn = Connection()
        results = [{
            "tour": "CHALLENGER", "match_date": date(2026, 12, 9),
            "player_a": "Ben Jones", "player_b": "Alex Smith",
            "winner_side": "A", "winner_name": "Ben Jones",
            "score_raw": "6-4 6-4", "set_score_a": 2, "set_score_b": 0,
            "result_type": "regular", "source_status": "final", "source": "TDI",
            "source_match_id": "official-1",
            "tournament": "Nonthaburi Challenger", "tournament_slug": "nonthaburi",
        }]
        result = mark_finished_events_from_archive(conn, results)
        self.assertEqual(result["marked_finished"], 1)
        self.assertEqual(result["results_attached"], 1)
        update_sql = conn.queries[1].casefold()
        self.assertIn("set status=case when %s = 'cancelled' then 'cancelled' else 'finished' end", update_sql)
        self.assertIn("metadata=jsonb_set", update_sql)
        self.assertIn("result_review", update_sql)
        self.assertEqual(conn.params[1][0], "regular")
        self.assertIn("official-1", conn.params[1][1])
        self.assertEqual(conn.commits, 1)

    def test_mark_finished_does_not_attach_one_set_regular_result_to_best_of_three(self):
        from datetime import datetime, timezone
        from src.results_archive import mark_finished_events_from_archive

        event = {
            "id": "event-incomplete",
            "kickoff_utc": datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc),
            "tournament_name": "Blumenau Challenger",
            "tourney_name": "Blumenau Challenger",
            "competition_label": "ATP Challenger",
            "status": "scheduled",
            "player_a": "Lorenzo Rodriguez",
            "player_b": "Alvaro Guillen Meza",
            "best_of": 3,
        }
        class Cursor:
            rowcount = 1
            def __init__(self, connection):
                self.connection = connection
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def execute(self, query, params=None):
                self.connection.queries.append(query)
                self.connection.params.append(params)
            def fetchall(self): return [event]
        class Connection:
            def __init__(self):
                self.queries = []
                self.params = []
                self.commits = 0
            def cursor(self): return Cursor(self)
            def commit(self): self.commits += 1

        conn = Connection()
        results = [{
            "tour": "CHALLENGER", "match_date": date(2026, 12, 9),
            "player_a": "L.Rodriguez", "player_b": "A.Guillen Meza",
            "winner_side": "B", "winner_name": "A.Guillen Meza",
            "score_raw": "4-6", "set_score_a": 0, "set_score_b": 1,
            "result_type": "regular", "source_status": "final", "source": "TDI",
            "source_match_id": "incomplete-one-set",
            "tournament": "Blumenau Open de Tenis",
        }]
        result = mark_finished_events_from_archive(conn, results)
        self.assertEqual(result["checked"], 1)
        self.assertEqual(result["results_attached"], 0)
        self.assertEqual(len(conn.queries), 1)  # SELECT only; no UPDATE
        self.assertEqual(conn.commits, 1)

    def test_mark_finished_skips_database_when_archive_is_empty(self):
        from src.results_archive import mark_finished_events_from_archive
        class Connection:
            def cursor(self):
                raise AssertionError("empty archive must not query Neon")
        self.assertEqual(
            mark_finished_events_from_archive(Connection(), []),
            {"checked": 0, "marked_finished": 0, "results_attached": 0, "ambiguous": 0},
        )


class ResultsArchiveIdentityTests(unittest.TestCase):
    def test_winner_identity_uses_compatible_initials_not_surname_only(self):
        from src.results_archive import _same_person

        self.assertTrue(_same_person("M.Bouzige", "Manuel Bouzige"))
        self.assertTrue(_same_person("J.S. Gomez", "Juan Sebastian Gomez"))
        self.assertFalse(_same_person("J.Gomez", "Juan Sebastian Gomez"))
        self.assertTrue(_same_person(
            "J.Gomez", "Juan Sebastian Gomez", allow_tdi_initials=True
        ))
        self.assertFalse(_same_person(
            "K.Gomez", "Juan Sebastian Gomez", allow_tdi_initials=True
        ))
        self.assertFalse(_same_person("M.Bouzige", "Nicolas Bouzige"))


if __name__ == "__main__":
    unittest.main()


    def test_archive_event_result_payload_orients_regular_result_to_canonical_players(self):
        from datetime import datetime, timezone
        from src.results_archive import _archive_event_result_payload

        event = {
            "kickoff_utc": datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc),
            "player_a": "Ivanov Ivan",
            "player_b": "Karol Milos",
        }
        official = {
            "match_date": date(2026, 12, 12),
            "player_a": "I.Ivanov",
            "player_b": "M.Karol",
            "winner_side": "B",
            "winner_name": "M.Karol",
            "score_raw": "2-6 6-4 2-6",
            "set_score_a": 1,
            "set_score_b": 2,
            "result_type": "regular",
            "source": "TDI",
            "source_match_id": "official-karol-match",
            "source_status": "final",
        }
        payload = _archive_event_result_payload(event, official)
        self.assertIsNotNone(payload)
        self.assertEqual(payload["winner_side"], "B")
        self.assertEqual(payload["winner_name"], "Karol Milos")
        self.assertEqual(payload["score_raw"], "2-6 6-4 2-6")
        self.assertEqual((payload["set_score_a"], payload["set_score_b"]), (1, 2))

    def test_archive_event_result_payload_preserves_retirement_and_reverses_score(self):
        from datetime import datetime, timezone
        from src.results_archive import _archive_event_result_payload

        event = {
            "kickoff_utc": datetime(2026, 12, 12, 14, 0, tzinfo=timezone.utc),
            "player_a": "Gomez Federico Agustin",
            "player_b": "Villanueva Gonzalo",
        }
        official = {
            "match_date": date(2026, 12, 12),
            "player_a": "G.Villanueva",
            "player_b": "F.Gomez",
            "winner_side": "A",
            "winner_name": "G.Villanueva",
            "score_raw": "6-3 2-0",
            "set_score_a": 1,
            "set_score_b": 0,
            "result_type": "retirement",
            "source": "TDI",
            "source_match_id": "official-retirement-match",
            "source_status": "final",
        }
        payload = _archive_event_result_payload(event, official)
        self.assertIsNotNone(payload)
        self.assertEqual(payload["result_type"], "retirement")
        self.assertEqual(payload["winner_side"], "B")
        self.assertEqual(payload["winner_name"], "Villanueva Gonzalo")
        self.assertEqual(payload["score_raw"], "3-6 0-2")
        self.assertEqual((payload["set_score_a"], payload["set_score_b"]), (0, 1))
