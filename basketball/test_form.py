"""Uruchom: python -m basketball.test_form"""
import json

from basketball.form import build, player_key

assert player_key("Kelly Oubre Jr.") == "kelly oubre" and player_key("Nikola Jokić") == "jokic nikola" and player_key("Stephen Curry") == "curry stephen"
rows = {r["key"]: r for r in build()}
teams = [k for k in rows if k.startswith("team:")]
assert len(teams) == 30 and all(90 < rows[k]["stats"]["for"] < 140 and 90 < rows[k]["stats"]["against"] < 140 for k in teams)
players = [r for k, r in rows.items() if k.startswith("player:")]
assert len(players) > 350 and all(len(r["stats"]["pts"]) == len(r["stats"]["min"]) <= 20 for r in players)
for k in teams:
    v = rows[k]["stats"]["view"]
    assert v["n"] == rows[k]["stats"]["games"] == len(v["games"]) and v["games"][0][0] == rows[k]["last"] and 90 < v["s"]["ortg"] < 135 and 45 < v["s"]["efg"] < 65 and 40 < v["s"]["reb"] < 60, (k, v["s"])
# Suma całej ligi musi się zgadzać: punkty zdobyte = stracone, zbiórki średnio 50%.
avg = lambda f: sum(rows[k]["stats"]["view"]["s"][f] for k in teams) / 30
assert abs(avg("ortg") - avg("drtg")) < 0.5 and abs(avg("reb") - 50) < 0.5
b = rows["player:booker devin"]["stats"]["view"]
assert 25 < b["s"]["usg"] < 40 and b["games"][0][4] == rows["player:booker devin"]["stats"]["pts"][-1] and b["s"]["min"] > 25
json.dumps(list(rows.values()), allow_nan=False)
print("ok")
