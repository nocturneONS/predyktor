"""Tabela NFL z wyników meczów (właściciel, 29.12.2026, 19:05). Źródło: nflverse (CC BY 4.0), plik odświeżany co kilka minut w dniu meczów.

Konferencja ma kolejność rozstawienia: miejsca 1–4 to najlepsze drużyny czterech dywizji, 5–7 dzikie karty, dalej reszta. Równe bilanse rozstrzygamy zasadami NFL:
dywizja: mecze między sobą, bilans w dywizji, wspólni rywale, konferencja, siła pokonanych, siła terminarza; konferencja: mecze między sobą, konferencja, wspólni rywale (min. 4), siła pokonanych, siła terminarza.
Dalsze kryteria (miejsca w punktach, przyłożenia, rzut monetą) zastępuje różnica punktów. Zgodność z historią: test_nfl.py.
"""
from __future__ import annotations

import csv
import io
import time
from collections import defaultdict
from datetime import date

from standings import form

URL = "https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv"
DIVISIONS = {"AFC": {"East": "BUF MIA NE NYJ", "North": "BAL CIN CLE PIT", "South": "HOU IND JAX TEN", "West": "DEN KC LAC LV"},
             "NFC": {"East": "DAL NYG PHI WAS", "North": "CHI DET GB MIN", "South": "ATL CAR NO TB", "West": "ARI LA SEA SF"}}
CONF = {t: c for c, d in DIVISIONS.items() for v in d.values() for t in v.split()}
DIV = {t: n for d in DIVISIONS.values() for n, v in d.items() for t in v.split()}
NAMES = {"ARI": "Arizona Cardinals", "ATL": "Atlanta Falcons", "BAL": "Baltimore Ravens", "BUF": "Buffalo Bills", "CAR": "Carolina Panthers", "CHI": "Chicago Bears", "CIN": "Cincinnati Bengals", "CLE": "Cleveland Browns",
         "DAL": "Dallas Cowboys", "DEN": "Denver Broncos", "DET": "Detroit Lions", "GB": "Green Bay Packers", "HOU": "Houston Texans", "IND": "Indianapolis Colts", "JAX": "Jacksonville Jaguars", "KC": "Kansas City Chiefs",
         "LA": "Los Angeles Rams", "LAC": "Los Angeles Chargers", "LV": "Las Vegas Raiders", "MIA": "Miami Dolphins", "MIN": "Minnesota Vikings", "NE": "New England Patriots", "NO": "New Orleans Saints", "NYG": "New York Giants",
         "NYJ": "New York Jets", "PHI": "Philadelphia Eagles", "PIT": "Pittsburgh Steelers", "SEA": "Seattle Seahawks", "SF": "San Francisco 49ers", "TB": "Tampa Bay Buccaneers", "TEN": "Tennessee Titans", "WAS": "Washington Commanders"}
MOVED = {"OAK": "LV", "SD": "LAC", "STL": "LA", "LAR": "LA", "JAC": "JAX", "WSH": "WAS", "ARZ": "ARI"}


def pct(l) -> float:
    return (l.count("w") + l.count("d") / 2) / len(l) if l else 0


class Season:
    """games: (dzień, gospodarz, gość, punkty, punkty)."""

    def __init__(self, games):
        self.met, self.net = defaultdict(list), defaultdict(int)
        for _, h, a, x, y in games:
            for t, o, p, q in ((h, a, x, y), (a, h, y, x)):
                self.met[t].append((o, "w" if p > q else "d" if p == q else "l")); self.net[t] += p - q
        self.rec = {t: pct([r for _, r in self.met[t]]) for t in CONF}

    def among(self, t, who):
        return [r for o, r in self.met[t] if o in who]

    def strength(self, t, only=None):
        """Łączny bilans rywali (przy only="w" tylko pokonanych), każdy mecz liczy się osobno."""
        return pct([r for o, res in self.met[t] if only is None or res == only for _, r in self.met[o]])

    def rules(self, tied, wild):
        common = set.intersection(*({o for o, _ in self.met[t]} for t in tied)); same = lambda t: self.among(t, common)
        conf = lambda t: pct([r for o, r in self.met[t] if CONF[o] == CONF[t]])
        if not wild:
            yield lambda t: pct(self.among(t, tied)); yield lambda t: pct([r for o, r in self.met[t] if CONF[o] == CONF[t] and DIV[o] == DIV[t]])
            yield lambda t: pct(same(t)); yield conf
        else:
            # Przy trzech i więcej drużynach liczy się tylko komplet zwycięstw albo porażek ze wszystkimi pozostałymi.
            def head(t):
                r = self.among(t, tied)
                if len(tied) == 2: return pct(r) if r else .5
                all_met = {o for o, _ in self.met[t] if o in tied} == set(tied) - {t}
                return 1 if all_met and set(r) == {"w"} else -1 if all_met and set(r) == {"l"} else 0
            yield head; yield conf
            if all(len(same(t)) >= 4 for t in tied): yield lambda t: pct(same(t))
        yield lambda t: self.strength(t, "w"); yield self.strength; yield lambda t: self.net[t]; yield lambda t: [-ord(c) for c in t]

    def best(self, teams, wild=False):
        """Pierwsza z drużyn. Kto odpada na danym kryterium, wypada, a pozostali zaczynają od pierwszego kryterium."""
        top = max(self.rec[t] for t in teams); tied = [t for t in teams if self.rec[t] == top]
        while len(tied) > 1:
            for rule in self.rules(tied, wild):
                got = {t: rule(t) for t in tied}; high = max(got.values()); left = [t for t in tied if got[t] == high]
                if len(left) < len(tied): tied = left; break
        return tied[0]

    def ranked(self, teams):
        left, out = list(teams), []
        while left: out.append(self.best(left)); left.remove(out[-1])
        return out

    def conference(self, name):
        divs = {d: self.ranked(v.split()) for d, v in DIVISIONS[name].items()}; out = []
        for part in ([[v[0]] for v in divs.values()], [v[1:] for v in divs.values()]):
            # W każdej chwili o miejsce ubiega się tylko najlepsza jeszcze niewybrana drużyna każdej dywizji.
            while any(part):
                t = self.best([v[0] for v in part if v], True); out.append(t); next(v for v in part if v and v[0] == t).pop(0)
        return out


def download(wait: int = 30) -> str:
    """nflverse podmienia plik co kilka minut i przez chwilę go nie ma (404, 29.12.2026, 19:46), więc próbujemy do 8 razy."""
    import requests
    from standings.build import UA
    for attempt in range(8):
        if attempt: time.sleep(wait)
        r = requests.get(URL, headers=UA, timeout=60)
        if r.ok and r.text.startswith("game_id,"): return r.text
    r.raise_for_status(); raise ValueError("plik meczów nie wygląda jak zwykle")


def read(text: str, season: int | None = None) -> tuple[int, list[dict]]:
    """Mecze sezonu zasadniczego; bez podanego sezonu ostatni, w którym rozegrano choć jeden."""
    rows = [r for r in csv.DictReader(io.StringIO(text)) if r["game_type"] == "REG"]
    y = season or max(int(r["season"]) for r in rows if r["home_score"].strip().isdigit())
    return y, [r | {k: MOVED.get(r[k], r[k]) for k in ("home_team", "away_team")} for r in rows if int(r["season"]) == y]


def played(rows: list[dict]) -> list[tuple]:
    """Tylko zakończone: wynik trwającego meczu nie wchodzi, bo kolumna result jest pusta do końca."""
    return sorted((date.fromisoformat(r["gameday"]), r["home_team"], r["away_team"], int(r["home_score"]), int(r["away_score"]), r["overtime"] == "1") for r in rows if r["result"].strip() not in ("", "NA") and r["home_score"].isdigit())


def table(games: list[tuple]) -> list[dict]:
    s, stat = Season([g[:5] for g in games]), {t: dict(w=0, d=0, l=0, gf=0, ga=0, home=[0, 0, 0], away=[0, 0, 0], seq="") for t in CONF}
    for _, h, a, x, y, _ in games:
        for t, p, q, where in ((h, x, y, "home"), (a, y, x, "away")):
            r = "w" if p > q else "d" if p == q else "l"; m = stat[t]
            m[r] += 1; m["gf"] += p; m["ga"] += q; m["seq"] += r; m[where]["wld".index(r)] += 1
    show = lambda v: "-".join(map(str, v if v[2] else v[:2])); out = []
    for c in DIVISIONS:
        for i, t in enumerate(s.conference(c), 1):
            m = stat[t]; n = m["w"] + m["d"] + m["l"]; q = m["seq"]
            out.append(dict(pos=i, team=NAMES[t], div=DIV[t], p=n, w=m["w"], d=m["d"], l=m["l"], gf=m["gf"], ga=m["ga"], diff=round((m["gf"] - m["ga"]) / n, 1) if n else 0, home=show(m["home"]), away=show(m["away"]),
                            streak=f"{q[-1]}{len(q) - len(q.rstrip(q[-1]))}" if q else "", conf=c, **({"zone": "po" if i <= 4 else "wild"} if i <= 7 else {})))
    return out


def nfl(text: str) -> dict:
    from standings.build import with_moves
    y, rows = read(text); games = played(rows); last = {}
    for d, h, a, *_ in games: last[NAMES[h]] = last[NAMES[a]] = d
    for t in NAMES.values(): last.setdefault(t, date.max)
    out = with_moves(table(games), last, lambda d: table([g for g in games if g[0] < d]))
    form.attach(out, form.team_games([(d, NAMES[h], NAMES[a], x, z, "po dogrywce" if ot and x != z else "") for d, h, a, x, z, ot in games]))
    late = [r for r in rows if r["result"].strip() in ("", "NA") and date.fromisoformat(r["gameday"]) < games[-1][0]]
    if late: print(f"::warning::nfl: bez wyniku mimo późniejszych meczów: {', '.join(r['game_id'] for r in late)}")
    return dict(id="nfl", sport="nfl", kind="nfl", name="NFL", season=f"{y}/{str(y + 1)[2:]}", as_of=games[-1][0].isoformat(), source="nflverse (CC BY 4.0)", source_url="https://github.com/nflverse/nflverse-data",
                tables=[dict(title=c, rows=[{k: v for k, v in r.items() if k != "conf"} for r in out if r["conf"] == c]) for c in DIVISIONS])
