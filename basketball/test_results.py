"""Uruchom: python -m basketball.test_results"""
from datetime import datetime, timezone

from basketball.results import TEAMS, URLS, code, collect, parse
from football.results import Api


def nba(i, home, away, hs, as_, st="FT", league="NBA"):
    return {"id": i, "date": "2026-12-23T00:30:00+00:00", "status": {"short": st}, "league": {"id": 12, "name": league}, "teams": {"home": {"name": home}, "away": {"name": away}},
            "scores": {"home": {"total": hs}, "away": {"total": as_}}}


def nhl(home, away, hs, as_, st, *periods):
    return {"id": 7, "date": "2026-12-23T00:00:00+00:00", "status": {"short": st}, "league": {"id": 57, "name": "NHL"}, "teams": {"home": {"name": home}, "away": {"name": away}},
            "scores": {"home": hs, "away": as_}, "periods": dict(zip(("first", "second", "third", "overtime", "penalties"), periods))}


assert len(TEAMS["nba"]) == 30 and len(TEAMS["nhl"]) == 32
assert code("Portland Trail Blazers", "nba") == "POR" and code("Philadelphia 76ers", "nba") == "PHI" and code("Montréal Canadiens", "nhl") == "MTL"
assert code("Vegas Golden Knights", "nhl") == "VGK" and code("St. Louis Blues", "nhl") == "STL" and code("Team LeBron", "nba") is None

r = parse(nba(1, "Boston Celtics", "Miami Heat", 118, 112, "AOT"), "nba")
assert (r["home"], r["away"], r["hs"], r["as"], r["h60"]) == ("BOS", "MIA", 118, 112, None)
assert (r["q1h"], r["q1a"]) == (None, None)
g = nba(8, "Boston Celtics", "Miami Heat", 118, 112)
g["scores"]["home"]["quarter_1"], g["scores"]["away"]["quarter_1"] = 31, 0
r = parse(g, "nba")
assert (r["q1h"], r["q1a"]) == (31, 0)
assert parse(nba(2, "Boston Celtics", "Miami Heat", 60, 50, "Q3"), "nba") is None              # trwa
assert parse(nba(3, "Boston Celtics", "Miami Heat", 100, 90, league="NBA - G League"), "nba") is None
unknown = set()
assert parse(nba(4, "Team LeBron", "Miami Heat", 100, 90), "nba", unknown) is None and unknown == {"Team LeBron"}

r = parse(nhl("Boston Bruins", "New York Rangers", 4, 2, "FT", "1-0", "1-2", "2-0", None, None), "nhl")
assert (r["hs"], r["as"], r["h60"], r["a60"]) == (4, 2, 4, 2)
r = parse(nhl("Boston Bruins", "New York Rangers", 3, 2, "AOT", "1-0", "1-2", "0-0", "1-0", None), "nhl")
assert (r["hs"], r["as"], r["h60"], r["a60"]) == (3, 2, 2, 2)
for given in ((2, 2), (2, 3)):  # źródło podaje remis albo już z golem za karne
    r = parse(nhl("Boston Bruins", "New York Rangers", *given, "AP", "1-0", "1-2", "0-0", "0-0", "1-2"), "nhl")
    assert (r["hs"], r["as"], r["h60"], r["a60"]) == (2, 3, 2, 2)
r = parse(nhl("Boston Bruins", "New York Rangers", 4, 2, "FT", "1-0", "1-2", "0-0", None, None), "nhl")   # tercje nie zgadzają się z wynikiem
assert r["hs"] == 4 and r["h60"] is None
assert parse(nhl("Boston Bruins", "New York Rangers", 2, 2, "AP", "1-0", "1-2", "0-0", "0-0", None), "nhl") is None


class Session:
    calls = []

    def get(self, url, params, headers, timeout):
        self.calls.append((url, params["date"], headers["x-apisports-key"]))
        body = {"errors": {"plan": "date"}, "response": []} if params["date"] == "2026-12-22" else {"errors": [], "response": [nba(1, "Boston Celtics", "Miami Heat", 118, 112)]}
        return type("R", (), {"raise_for_status": lambda s: None, "headers": {"x-ratelimit-requests-remaining": "97"}, "json": lambda s: body})()


rows, _ = collect(Api("k", Session(), 0, URLS["nba"]), "nba", datetime(2026, 12, 23, 6, tzinfo=timezone.utc))   # błąd jednego dnia nie zatrzymuje drugiego
assert len(rows) == 1 and Session.calls == [("https://v1.basketball.api-sports.io/games", d, "k") for d in ("2026-12-22", "2026-12-23")]
# Euroliga z tej samej odpowiedzi; Euroliga kobiet i EuroCup nie wchodzą.
class Euro(Session):
    def get(self, url, params, headers, timeout):
        games = [nba(1, "Boston Celtics", "Miami Heat", 118, 112), nba(7, "Real Madrid", "Partizan Belgrade", 86, 76, league="Euroleague"), nba(8, "Fenerbahce", "Real Madrid", 86, 76, league="Euroleague Women"), nba(9, "Real Madrid", "Nieznany", 86, 76, league="Euroleague")]
        return type("R", (), {"raise_for_status": lambda s: None, "headers": {}, "json": lambda s: {"errors": [], "response": games}})()


also = {"euroleague": ({}, set())}
rows, _ = collect(Api("k", Euro(), 0, URLS["nba"]), "nba", datetime(2026, 12, 23, 6, tzinfo=timezone.utc), also)
assert [r["home"] for r in rows] == ["BOS"] and also["euroleague"][1] == {"Nieznany"}
assert [(r["league"], r["home"], r["away"], r["hs"], r["as"]) for r in also["euroleague"][0].values()] == [("euroleague", "RMA", "PTZ", 86, 76)]
print("nba/nhl/euroliga results: OK")
