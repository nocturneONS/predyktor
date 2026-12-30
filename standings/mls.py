"""Tabela MLS (właściciel, 30.12.2026, 12:34): dwie konferencje, mecze z football-data.co.uk (archiwum/Football/USA/USA.csv).

Plik nie odróżnia fazy zasadniczej od play-off, a play-off gra się po niej: liczymy tylko tyle meczów każdej drużyny, ile ma faza zasadnicza.
Kolejność ligi: punkty, zwycięstwa, różnica bramek, gole. Dalszych kryteriów (kartki, mecze wyjazdowe) nie liczymy.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

EAST = {"Atlanta Utd", "CF Montreal", "Charlotte", "Chicago Fire", "Columbus Crew", "DC United", "FC Cincinnati", "Inter Miami", "Nashville SC", "New England Revolution", "New York City", "New York Red Bulls", "Orlando City", "Philadelphia Union", "Toronto FC"}
WEST = {"Austin FC", "Colorado Rapids", "FC Dallas", "Houston Dynamo", "Los Angeles FC", "Los Angeles Galaxy", "Minnesota United", "Portland Timbers", "Real Salt Lake", "San Diego FC", "San Jose Earthquakes", "Seattle Sounders", "Sporting Kansas City", "St. Louis City", "Vancouver Whitecaps"}
CONF = {"Konferencja Wschodnia": EAST, "Konferencja Zachodnia": WEST}
# sezon -> (mecze drużyny w fazie zasadniczej, miejsca z play-off, miejsca z dziką kartą). 2027: krótki sezon przejściowy, 14 meczów i play-off dla ośmiu.
RULES = {"2026": (34, 7, 9), "2027": (14, 8, 8)}


def games_of(path: Path) -> tuple[str, list[tuple]]:
    """Najnowszy sezon w pliku i jego mecze fazy zasadniczej od najstarszego."""
    from standings.build import rows_of
    rows = [r for r in rows_of(path) if (r.get("HG") or "").strip() and (r.get("AG") or "").strip()]; day = lambda r: datetime.strptime(r["Date"].strip(), "%d/%m/%Y").date()
    season = max(rows, key=day)["Season"].strip(); limit = RULES.get(season, (34, 0, 0))[0]; count: dict[str, int] = defaultdict(int); out = []
    for r in sorted((r for r in rows if r["Season"].strip() == season), key=lambda r: (day(r), r.get("Time") or "")):
        h, a = r["Home"].strip(), r["Away"].strip()
        if count[h] >= limit or count[a] >= limit: continue
        count[h] += 1; count[a] += 1; out.append((day(r), h, a, int(r["HG"]), int(r["AG"])))
    return season, out


def mls(today: date, path: Path | None = None) -> dict:
    from standings import form
    from standings.build import ARCH, CLUBS, extras, table, with_moves
    season, games = games_of(path or ARCH / "Football" / "USA" / "USA.csv"); teams = {t for g in games for t in g[1:3]}; strange = teams - EAST - WEST; club = lambda t: CLUBS.get(t, t)
    if strange: raise ValueError(f"drużyny bez konferencji: {sorted(strange)}")
    _, top, wild = RULES.get(season, (34, 0, 0)); more, tables = extras(games, []), []
    if not top: print(f"::warning::mls: brak zasad play-off dla sezonu {season}, miejsca bez oznaczeń")
    for title, mine in CONF.items():
        def rows(upto: date | None = None) -> list[dict]:
            out = [r for r in table([g for g in games if upto is None or g[0] < upto], "wins") if r["team"] in mine]
            for i, r in enumerate(out, 1): r["pos"] = i
            return out
        now = with_moves(rows(), {t: max(g[0] for g in games if t in g[1:3]) for t in teams & mine}, rows)
        for r in now:
            r |= more[r["team"]]
            if r["pos"] <= wild: r["zone"] = "po" if r["pos"] <= top else "wild"
            r["id"], r["team"] = r["team"], club(r["team"])
        form.attach(now, form.team_games([(d, club(h), club(a), x, z, "") for d, h, a, x, z in games])); tables.append(dict(title=title, rows=now))
    last = games[-1][0]; print(f"mls: sezon {season}, {len(games)} meczów do {last}")
    return dict(id="mls", sport="football", kind="football", name="MLS", flag="us", season=season, as_of=last.isoformat(), last=last.isoformat(), source="football-data.co.uk", source_url="https://www.football-data.co.uk/", tables=tables)
