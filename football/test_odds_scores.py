"""The Odds API: tylko zakończone mecze, jedno zapytanie i tylko gdy coś czeka, klucz nigdy w logu. Bez sieci."""
import contextlib
import io
import os
import sys
import types
from datetime import datetime, timezone

import pandas as pd

from football import odds_scores as o
from football.daily import settle
from football.data import load_extra
from football.results import merge


def game(i, home, away, h, a, start="2027-02-21T01:30:00Z", done=True):
    return {"id": str(i), "completed": done, "commence_time": start, "home_team": home, "away_team": away, "scores": None if h is None else [{"name": away, "score": str(a)}, {"name": home, "score": str(h)}]}


def main():
    games = [game(1, "Inter Miami CF", "FC Cincinnati", 2, 2), game(2, "LA Galaxy", "Austin FC", 1, 0, done=False), game(3, "Toronto FC", "CF Montréal", None, None), game(4, "Seattle Sounders FC", "Portland Timbers", 1, 0, "2027-05-20T02:00:00Z")]
    r = o.rows("MLS", games); assert [(x["home"], x["date"], x["hg"], x["ag"]) for x in r] == [("Inter Miami CF", "2027-02-21", 2, 2)], r
    # Wynik trafia do archiwum i rozlicza mecz, a po przyjściu CSV liczy się plik.
    m = load_extra(); api = [{"source": "odds-api", **r[0], "hs": None, "as": None, "hst": None, "ast": None}]; d, unknown = merge(m, api); assert not unknown and len(d) == len(m) + 1
    want = [("sts", "7", "v1", "MLS", datetime(2027, 2, 21, 1, 30, tzinfo=timezone.utc), "Inter Miami", "FC Cincinnati")]; got = settle(d, want); assert [(g["hg"], g["ag"], g["src"]) for g in got] == [(2, 2, "odds-api")], got
    row = m.iloc[[-1]].assign(date=pd.Timestamp("2027-02-21"), Home="Inter Miami", Away="FC Cincinnati", HG=3.0, AG=2.0); got = settle(merge(pd.concat([m, row], ignore_index=True), api)[0], want); assert [(g["hg"], g["src"]) for g in got] == [(3, "football")], got

    # Pozostałe dyscypliny: skróty jak w kursach, remis w hokeju pominięty, nieznana nazwa zgłoszona.
    r, odd = o.others("nhl", [game(1, "St Louis Blues", "Montréal Canadiens", 4, 3), game(2, "Boston Bruins", "Utah Mammoth", 2, 2), game(3, "Team A", "New York Rangers", 5, 1)]); assert [(x["home"], x["away"], x["hs"], x["as_"]) for x in r] == [("STL", "MTL", 4, 3)] and odd == ["Team A"], (r, odd)
    assert o.others("nba", [game(1, "Los Angeles Clippers", "Portland Trail Blazers", 101, 99)])[0][0]["home"] == "LAC" and o.others("nfl", [game(1, "Kansas City Chiefs", "Buffalo Bills", 24, 24)])[0][0]["away"] == "BUF"
    from standings.euroleague import NAME
    assert all(o.team("euroleague", n) == k for k, n in NAME.items())

    mls, late, saved, settled, calls, left = [0], [], [], [], [], ["438"]
    class Db:
        def __enter__(self): return self
        def __exit__(self, *a): pass
        def cursor(self): return self
        def execute(self, q, args=None): self.q = q; settled.append(args) if q is o.SETTLE else None; self.rowcount = 1; return self
        def fetchone(self): return mls
        def fetchall(self): return [(x,) for x in late]
        def executemany(self, q, rows): saved.extend(rows)
    import requests
    def get(url, params, timeout):
        calls.append(url.removeprefix(o.URL)); return types.SimpleNamespace(status_code=200, headers={"x-requests-remaining": left[0]}, json=lambda: games if "soccer" in url else [game(9, "Denver Nuggets", "Indiana Pacers", 120, 110)])
    keep = requests.get, sys.modules.get("psycopg"); sys.modules["psycopg"] = types.SimpleNamespace(connect=lambda *a, **k: Db()); log = io.StringIO()
    try:
        os.environ["NEON_DATABASE_URL"] = "x"; os.environ.pop("ODDS_API_KEY", None); requests.get = get
        with contextlib.redirect_stdout(log):
            o.main(); assert not calls  # brak klucza
            os.environ["ODDS_API_KEY"] = "tajny"; o.main(); assert calls == [""]; calls.clear()  # nic nie czeka: tylko darmowa lista
            mls[0] = 3; o.main(); assert calls == ["", "soccer_usa_mls/scores/"] and len(saved) == 1 and not settled
            calls.clear(); late[:] = ["nba", "E0", "cs2"]; o.main(); assert calls == ["", "soccer_usa_mls/scores/", "soccer_epl/scores/", "basketball_nba/scores/"] and settled[0][1] == "nba" and '"DEN"' in settled[0][0]
            calls.clear(); left[0] = "90"; o.main(); assert calls == ["", "soccer_usa_mls/scores/"]  # mało kredytów: zostaje tylko MLS
            def broken(*a, **k): raise requests.ConnectionError("https://x/?apiKey=tajny")
            requests.get = broken; o.main()
        assert "438" in log.getvalue() and "tajny" not in log.getvalue()
    finally:
        requests.get = keep[0]; os.environ.pop("ODDS_API_KEY", None)
        if keep[1]: sys.modules["psycopg"] = keep[1]
        else: del sys.modules["psycopg"]
    print("odds_scores: OK")


if __name__ == "__main__":
    main()
