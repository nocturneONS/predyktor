"""MLS: prognozy 12 lig bez zmian, każdy zapis drużyny jednoznaczny, pierwsza kolejka po zimie ma prognozę."""
import pandas as pd

from football.data import EXTRA, load, load_extra, with_extra
from football.names import ALIASES, index, match
from football.predict import predict, team_names


def main():
    d, m = load(), load_extra(); full = with_extra(d, m); assert set(m["Div"]) == set(EXTRA) and len(full) == len(d) + len(m)
    now = m[m["season"] == m["season"].max()]; teams = set(now["Home"]) | set(now["Away"]); ix = index("MLS", teams); assert len(teams) == 30 and set(ALIASES["MLS"]) <= teams, set(ALIASES["MLS"]) - teams
    for t in teams:
        assert match(ix, t) == t, t
        for a in filter(None, ALIASES["MLS"].get(t, "").split("|")): assert match(ix, a) == (None if a == "los angeles" else t), (t, a, match(ix, a))
    assert match(ix, "New York") is None and match(ix, "Los Angeles") is None  # dwie drużyny w mieście: nie zgadujemy
    assert team_names(full)["MLS"]["la galaxy"] == "Los Angeles Galaxy"
    e = d[(d["Div"] == "E0")].iloc[-1]; day = (d["date"].max() + pd.Timedelta(days=2)).date(); fx = [{"id": "e", "league": "E0", "start": f"{day}T15:00:00Z", "home": e.Home, "away": e.Away}]
    start = f"{(m['date'].max() + pd.Timedelta(days=113)).date()}T01:30:00Z"; usa = [{"id": "m", "league": "MLS", "start": start, "home": "Inter Miami CF", "away": "FC Cincinnati"}]
    alone, both = predict(fx, d), predict(fx + usa, full); by = {p["id"]: p for p in both["predictions"]}
    assert alone["predictions"][0] == by["e"], "MLS zmieniła prognozę innej ligi"
    p = by["m"]["p"]; draw = 1 - p["home"] - p["away"]; assert .15 < draw < .4 and p["home"] > .2, p
    print(f"mls: OK, prognozy {len(by)}")


if __name__ == "__main__":
    main()
