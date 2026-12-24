"""Uruchom: python -m basketball.test_form"""
from basketball.form import build, player_key

assert player_key("Kelly Oubre Jr.") == "kelly oubre" and player_key("Nikola Jokić") == "jokic nikola" and player_key("Stephen Curry") == "curry stephen"
rows = {r["key"]: r for r in build()}
teams = [k for k in rows if k.startswith("team:")]
assert len(teams) == 30 and all(90 < rows[k]["stats"]["for"] < 140 and 90 < rows[k]["stats"]["against"] < 140 for k in teams)
players = [r for k, r in rows.items() if k.startswith("player:")]
assert len(players) > 350 and all(len(r["stats"]["pts"]) == len(r["stats"]["min"]) <= 20 for r in players)
print("ok")
