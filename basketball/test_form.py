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
# Bezpośrednie mecze od 2025 r.: obie strony mają te same mecze, a mecze tego sezonu są wśród nich.
for k in teams:
    v = rows[k]["stats"]["view"]
    for opp, x in v["h2h"].items():
        back = rows["team:" + opp]["stats"]["view"]["h2h"][k[5:]]
        assert [g[0] for g in x] == [g[0] for g in back] == sorted((g[0] for g in x), reverse=True) and all(g[2] == o[3] and g[1] != o[1] and g[0] >= "2025" for g, o in zip(x, back)), (k, opp)
        assert [g[0] for g in v["games"] if g[1] == opp] == [g[0] for g in x][:sum(g[1] == opp for g in v["games"])] and len(x) < 20
b = rows["player:booker devin"]["stats"]["view"]
assert 25 < b["s"]["usg"] < 40 and b["games"][0][4] == rows["player:booker devin"]["stats"]["pts"][-1] and b["s"]["min"] > 25
json.dumps(list(rows.values()), allow_nan=False)
print("ok")
