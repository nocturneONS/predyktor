"""Jednorazowy test: czy API-Football podaje xG dla Ekstraklasy. Wypisuje tylko liczby, bez danych konta."""
import os
from football.results import Api, ApiError

api = Api(os.environ["API_SPORTS_KEY"])
lg = api.get("/leagues", id=106)[0]
print("liga:", lg["league"]["name"], lg["country"]["name"])
for s in lg["seasons"][-4:]:
    print("sezon", s["year"], "statystyki meczów:", s["coverage"]["fixtures"]["statistics_fixtures"])
for season in (2026, 2025, 2024):
    try:
        done = [f for f in api.get("/fixtures", league=106, season=season) if f["fixture"]["status"]["short"] == "FT"]
    except ApiError as e:
        print("sezon", season, "niedostępny:", e)
        continue
    print("sezon", season, "meczów:", len(done))
    for f in (done[0], done[len(done) // 2], done[-1]):
        st = api.get("/fixtures/statistics", fixture=f["fixture"]["id"])
        print(" ", f["fixture"]["date"][:10], "xG:", [next((s["value"] for s in t["statistics"] if s["type"] == "expected_goals"), "brak pola") for t in st])
    break
print("zapytań:", api.used, "zostało dziś:", api.left)
