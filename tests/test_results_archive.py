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


    def test_loads_standalone_atp_tour_archive_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.write_csv(tmp, "atp-tour", "2026-12-11.csv", [{
                "match_date": "2026-12-11", "tour": "CHALLENGER",
                "tournament": "Monastir 3 Challenger", "city": "Monastir",
                "player_a": "Lagutin Pavel", "player_b": "Perez Contri Sergi",
                "winner": "Perez Contri Sergi", "score": "6-4 6-3",
                "sets_a": "0", "sets_b": "2", "result_type": "regular",
                "source_provider": "ATP_TOUR", "source_match_id": "atp-tour-1",
            }])
            rows = load_official_results(tmp)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["tour"], "CHALLENGER")
            self.assertEqual(rows[0]["source"], "ATP_TOUR")
            self.assertEqual(rows[0]["winner_side"], "B")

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
            "winner_side": "A", "result_type": "regular", "source_status": "final",
            "tournament": "Nonthaburi Challenger", "tournament_slug": "nonthaburi",
        }]
        result = mark_finished_events_from_archive(conn, results)
        self.assertEqual(result["marked_finished"], 1)
        update_sql = conn.queries[1].casefold()
        self.assertIn("set status='finished'", update_sql)
        self.assertNotIn("metadata", update_sql)
        self.assertEqual(conn.commits, 1)

    def test_mark_finished_skips_database_when_archive_is_empty(self):
        from src.results_archive import mark_finished_events_from_archive
        class Connection:
            def cursor(self):
                raise AssertionError("empty archive must not query Neon")
        self.assertEqual(
            mark_finished_events_from_archive(Connection(), []),
            {"checked": 0, "marked_finished": 0, "ambiguous": 0},
        )


if __name__ == "__main__":
    unittest.main()
