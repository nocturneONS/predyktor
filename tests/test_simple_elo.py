import csv
import tempfile
import unittest
from pathlib import Path

from src.prediction.simple_elo import Ratings, probability, replay


class SimpleEloTests(unittest.TestCase):
    def test_swapping_players_gives_complement(self):
        r = Ratings()
        r.update([("a", "b", "Clay", 1)])
        w = [0.8, 0.5, 0.3]
        p = probability(w, r.features("a", "b", "Clay", 10, 50))
        q = probability(w, r.features("b", "a", "Clay", 50, 10))
        self.assertAlmostEqual(p + q, 1.0)
        self.assertGreater(p, 0.5)

    def test_missing_surface_and_rank_are_neutral(self):
        r = Ratings()
        r.update([("a", "b", "Hard", 1)])
        overall, surface, rank = r.features("a", "b", None, "", None)
        self.assertEqual(overall, surface)
        self.assertEqual(rank, 0.0)

    def test_surface_rating_is_separate(self):
        r = Ratings()
        r.update([("a", "b", "Hard", 1)])
        self.assertEqual(r.features("a", "b", "Clay", 1, 1)[1], 0.0)

    def test_same_day_results_do_not_leak(self):
        fields = ["tourney_date", "competition_level", "player_a_id", "player_b_id", "surface", "a_rank_pre", "b_rank_pre", "target_a_win"]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "x.csv"
            with path.open("w", newline="", encoding="utf-8") as handle:
                writer = csv.writer(handle)
                writer.writerow(fields)
                writer.writerow(["20260202", "ATP_TOUR", "a", "b", "Hard", 1, 1, 1])
                writer.writerow(["20260101", "ATP_TOUR", "a", "b", "Hard", 1, 1, 1])
                writer.writerow(["20260101", "ATP_TOUR", "a", "c", "Hard", 1, 1, 1])
            _, rows = replay(path)
        self.assertEqual([r["x"][0] for r in rows[:2]], [0.0, 0.0])
        self.assertGreater(rows[2]["x"][0], 0.0)


if __name__ == "__main__":
    unittest.main()
