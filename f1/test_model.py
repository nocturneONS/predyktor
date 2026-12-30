"""Uruchom: python -m f1.test_model (bez sieci: wymyślony sezon)."""
import numpy as np

from f1.model import entrants, exam, predict

rng = np.random.default_rng(2); cars = [(f"driver-{chr(97 + i)}", f"team-{chr(97 + i // 2)}") for i in range(20)]; done = []
for season in (2023, 2024):
    for n in range(20):
        order = np.argsort(np.arange(20) + rng.normal(0, 3, 20)); f = [None] * 20
        for place, i in enumerate(order, 1): f[i] = place
        f[int(order[-1])] = None; done.append({"season": season, "race": f"race-{n}", "round": n + 1, "cars": cars, "finish": f, "quali": f})
p = predict(done, {"season": 2025, "race": "bahrain", "cars": cars}); at = {(x["market"], x["runner"]): x["p"] for x in p}
assert len(p) == 7 * 20 + 2 * 20 * 19 and all(0 < x["p"] < 1 for x in p)
assert at["quali_duel", "driver-a>driver-t"] > .9 and abs(at["quali_duel", "driver-c>driver-d"] + at["quali_duel", "driver-d>driver-c"] - 1) < 2e-3
assert at["podium", "driver-a"] > .5 > .1 > at["podium", "driver-t"] and at["duel", "driver-a>driver-t"] > .9
assert abs(at["duel", "driver-c>driver-d"] + at["duel", "driver-d>driver-c"] - 1) < 2e-3
for m, n in (("top2", 2), ("podium", 3), ("top5", 5), ("top6", 6), ("top10", 10)): assert abs(sum(v for (k, _), v in at.items() if k == m) - n) < .1  # miejsc jest dokładnie tyle
e = exam(done)["exam"]; assert e["podium"]["logloss"] < e["podium"]["no_knowledge"] and e["duel"]["logloss"] < .6
team = [{"constructorId": "x", "drivers": [{"driverId": "one", "rounds": "1-6, 9"}, {"driverId": "two", "rounds": "7-8"}, {"driverId": "spare", "rounds": "", "testDriver": "true"}, {"driverId": "full", "rounds": ""}]}]
assert [d for d, _ in entrants(team, 9)] == ["one", "full"] and [d for d, _ in entrants(team, 7)] == ["two", "full"]
print("ok: model Formuły 1")
