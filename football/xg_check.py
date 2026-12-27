"""Jednorazowy test: w ilu meczach Ekstraklasy 2024/25 API-Football podaje xG. Wypisuje tylko liczby."""
import os
from football.results import Api

api = Api(os.environ["API_SPORTS_KEY"])
done = sorted((f for f in api.get("/fixtures", league=106, season=2024) if f["fixture"]["status"]["short"] == "FT"), key=lambda f: f["fixture"]["date"])
picks = [done[i] for i in range(8, len(done), 17)] + done[-4:-1]
ok = 0
for f in picks:
    st = api.get("/fixtures/statistics", fixture=f["fixture"]["id"])
    v = [next((s["value"] for s in t["statistics"] if s["type"] == "expected_goals"), None) for t in st]
    good = len(v) == 2 and None not in v
    ok += good
    print(f["fixture"]["date"][:10], f["league"]["round"], "jest" if good else "BRAK")
print("xG w", ok, "z", len(picks), "| zapytań:", api.used, "zostało dziś:", api.left)
