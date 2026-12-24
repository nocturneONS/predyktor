import json
import unittest

from src.prediction.simple_daily import MODEL_FILE, SAVE, UPCOMING, predict_rows
from src.prediction.simple_elo import Ratings

WEIGHTS = json.loads(MODEL_FILE.read_text(encoding="utf-8"))["weights"]


def row(**over):
    return {"id": 1, "event_id": "e1", "tour": "CHALLENGER", "competition_level": "ATP_CHALLENGER", "player_a_id": "A1",
            "player_b_id": "B1", "surface": None, "rank_a": "100", "rank_b": "300", **over}


class SimpleDailyTests(unittest.TestCase):
    def setUp(self):
        self.ratings = {"ATP": Ratings(), "WTA": Ratings()}
        self.ratings["ATP"].update([("A1", "B1", "Clay", 1)] * 5)

    def test_better_player_is_favourite_and_surface_comes_from_calendar(self):
        out = predict_rows([row()], {"e1": "Clay"}, self.ratings, WEIGHTS)[0]
        self.assertGreater(out["p_a"], 0.5)
        self.assertEqual(out["surface"], "Clay")

    def test_challenger_uses_atp_ratings_and_wta_its_own(self):
        same_rank = {"rank_a": None, "rank_b": None}
        self.assertGreater(predict_rows([row(**same_rank)], {}, self.ratings, WEIGHTS)[0]["p_a"], 0.5)
        self.assertEqual(predict_rows([row(tour="WTA", competition_level="WTA_TOUR", **same_rank)], {}, self.ratings, WEIGHTS)[0]["p_a"], 0.5)

    def test_unknown_level_falls_back_and_missing_player_is_skipped(self):
        out = predict_rows([row(competition_level="ATP_QUALIFYING_X"), row(player_b_id=None)], {}, self.ratings, WEIGHTS)
        self.assertEqual(len(out), 1)

    def test_never_writes_after_start(self):
        self.assertIn("e.scheduled_at > now()", SAVE)
        self.assertIn("e.scheduled_at > now()", UPCOMING)


if __name__ == "__main__":
    unittest.main()
