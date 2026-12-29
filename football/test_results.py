"""Pobieranie wyników: wybór meczów, statystyki, limit, brak powtórek, łączenie z archiwum. Bez sieci."""
from football.data import load
from football.results import LEAGUES, Api, ApiError, collect, merge


def fx(i, league=39, status="FT", home="Manchester United", away="Leeds", hg=2, ag=1, stats=True):
    s = lambda t, a, b: {"team": {"id": t}, "statistics": [{"type": "Shots on Goal", "value": a}, {"type": "Total Shots", "value": b}]}
    return {"fixture": {"id": i, "date": "2026-12-22T20:00:00+00:00", "status": {"short": status}}, "league": {"id": league},
            "teams": {"home": {"id": 1, "name": home}, "away": {"id": 2, "name": away}}, "goals": {"home": hg, "away": ag}, "statistics": [s(2, 3, 9), s(1, 6, 15)] if stats else []}


class Fake:
    def __init__(self, day, left=90, errors=None):
        self.day, self.left, self.errors, self.calls = day, left, errors, []

    def get(self, url, params, headers, timeout):
        self.calls.append(params); self.left -= 1
        found = self.day if "date" in params else [f for f in self.day if str(f["fixture"]["id"]) == params["id"]]
        body = {"errors": self.errors or [], "response": [{**f, "statistics": []} for f in found] if "date" in params else found}
        return type("R", (), {"headers": {"x-ratelimit-requests-remaining": str(self.left)}, "raise_for_status": lambda s: None, "json": lambda s: body})()


def main():
    day = [fx(1), fx(2, league=999), fx(3, status="NS"), fx(4, league=78), fx(5)]
    f = Fake(day); rows = collect(Api("k", f, 0), "2026-12-22", {"5"})
    assert [r["id"] for r in rows] == ["1", "4"] and len(f.calls) == 3, f.calls   # 1 lista + 2 mecze; obca liga, nierozegrany i pobrany pominięte
    assert (rows[0]["hs"], rows[0]["as"], rows[0]["hst"], rows[0]["ast"]) == (15, 9, 6, 3)
    f = Fake(day, left=11); rows = collect(Api("k", f, 0), "2026-12-22", set())
    assert len(f.calls) == 1 and len(rows) == 3 and all(r["hst"] is None for r in rows)   # limit: sam wynik, bez statystyk
    try:
        collect(Api("k", Fake([], errors={"plan": "Free plans do not have access"}), 0), "2026-12-22", set())
        raise AssertionError("błąd planu nie może wyglądać jak dzień bez meczów")
    except ApiError:
        pass
    d = load(); d = d[d["date"] < "2026-12-15"].reset_index(drop=True)  # dopisywane co dzień prawdziwe mecze nie mogą psuć testu
    api = [{"league": "E0", "date": "2026-12-22", "home": "Manchester United", "away": "Leeds", "hg": 2, "ag": 1, "hs": 15, "as": 9, "hst": 6, "ast": 3},
           {"league": "E0", "date": "2026-09-01", "home": "Arsenal", "away": "Leeds", "hg": 2, "ag": 1, "hs": 1, "as": 1, "hst": 1, "ast": 1},
           {"league": "E0", "date": "2026-12-22", "home": "Nieznany", "away": "Leeds", "hg": 2, "ag": 1, "hs": 1, "as": 1, "hst": 1, "ast": 1}]
    m, unknown = merge(d, api)
    assert len(m) == len(d) + 1 and unknown == ["E0: Nieznany"]
    added = m[(m["date"] == "2026-12-22") & (m["Home"] == "Man United")]; assert [(r.Away, r.HG, r.AST) for r in added.itertuples()] == [("Leeds", 2, 3)]   # archiwum bywa już nowsze niż ten dzień
    assert len(set(LEAGUES.values())) == 12 == len(LEAGUES)
    print("results: OK")


if __name__ == "__main__":
    main()
