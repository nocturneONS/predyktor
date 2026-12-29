"""Cechy modelu NFL: siła drużyn liczona mecz po meczu, zawsze tylko z wcześniejszych spotkań. Źródło: nflverse (CC BY 4.0).

Cztery oceny ataku i obrony: podania, biegi, punkty zdobyte i stracone, wszystkie poprawione o siłę rywala. Podania dzielimy na rozgrywającego i resztę drużyny,
bo zmiana rozgrywającego zmienia szanse bardziej niż cokolwiek innego. Rozgrywający jest z terminarza (nflverse podaje spodziewanego), a gdy go jeszcze nie ma: ten z poprzedniego meczu drużyny. Innych kontuzji model nie zna.
"""
from __future__ import annotations

import io
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

from standings.nfl import MOVED

ARCHIVE = Path(__file__).resolve().parent.parent / "archiwum" / "NFL"
STATS_URL = "https://github.com/nflverse/nflverse-data/releases/download/stats_team/stats_team_week_{0}.csv"
KEEP = ["game_id", "team", "attempts", "sacks_suffered", "passing_epa", "carries", "rushing_epa"]
# Szybkość uczenia ocen; dobrane na sezonach 2006–2021, sprawdzone na 2022–2026 (python -m nfl.model).
K = dict(pas=.02, qb=.08, rush=.03, pts=.05, back=.4, qb_new=-.15)


def load(games: str, current: pd.DataFrame | None = None) -> tuple[pd.DataFrame, pd.DataFrame]:
    """games: treść games.csv; current: statystyki bieżącego sezonu (archiwum ma zakończone)."""
    g = pd.read_csv(io.StringIO(games), low_memory=False)
    for c in ("home_team", "away_team"): g[c] = g[c].replace(MOVED)
    t = pd.read_csv(ARCHIVE / "team-week.csv.gz")
    if current is not None: t = pd.concat([t[~t["game_id"].isin(set(current["game_id"]))], current[KEEP]], ignore_index=True)
    t["team"] = t["team"].replace(MOVED)
    g["day"] = pd.to_datetime(g["gameday"]); g = g.sort_values(["day", "gametime", "game_id"], kind="stable").reset_index(drop=True)
    return g, t.dropna(subset=["team", "passing_epa", "rushing_epa"]).drop_duplicates(["game_id", "team"])


def build(g: pd.DataFrame, t: pd.DataFrame, k: dict = K) -> pd.DataFrame:
    s = {(r.game_id, r.team): (r.passing_epa / max(r.attempts + r.sacks_suffered, 1), r.rushing_epa / max(r.carries, 1)) for r in t.itertuples()}
    off, deff = ({m: defaultdict(float) for m in ("pas", "rush", "pts")} for _ in range(2)); qb = {}; last, starter, season = {}, {}, None
    mean = {"pas": .02, "rush": -.05, "pts": 21.5}; out = []
    for r in g.itertuples():
        if r.season != season:  # przerwa między sezonami: oceny wracają w stronę średniej
            if season is not None:
                for d in (off, deff):
                    for m in d.values():
                        for x in m: m[x] *= 1 - k["back"]
                for x in qb: qb[x] = [qb[x][0] * .85, qb[x][1]]
            season = r.season
        h, a = r.home_team, r.away_team; q = [x if isinstance(x, str) and x else starter.get(t) for x, t in ((r.home_qb_id, h), (r.away_qb_id, a))]
        val = [qb.get(x, [k["qb_new"], 0])[0] if x else 0. for x in q]; own = {h: (off["pas"][h] + val[0]), a: (off["pas"][a] + val[1])}
        neutral = r.location == "Neutral"; rest = [min(max((r.day - last[x]).days, 4), 14) if x in last else 7 for x in (h, a)]
        exp = {"pas": (own[h] - deff["pas"][a], own[a] - deff["pas"][h])}
        for m in ("rush", "pts"): exp[m] = (off[m][h] - deff[m][a], off[m][a] - deff[m][h])
        out.append(dict(game_id=r.game_id, season=r.season, day=r.day, home=h, away=a, pas=exp["pas"][0] - exp["pas"][1], rush=exp["rush"][0] - exp["rush"][1], pts=exp["pts"][0] - exp["pts"][1],
                        s_pas=sum(exp["pas"]), s_rush=sum(exp["rush"]), s_pts=sum(exp["pts"]), lg=mean["pts"] * 2, rest=(rest[0] - rest[1]) / 7, bye=(rest[0] >= 13) * 1. - (rest[1] >= 13), field=0. if neutral else 1.,
                        dome=float(r.roof in ("dome", "closed")), start=f"{r.gameday}T{r.gametime}",
                        margin=r.home_score - r.away_score, total=r.home_score + r.away_score))
        if pd.isna(r.home_score): continue
        last[h] = last[a] = r.day; starter.update({t: x for t, x in ((h, q[0]), (a, q[1])) if x}); hf = 0. if neutral else 1.1
        x, y = s.get((r.game_id, h)), s.get((r.game_id, a))
        if x and y:
            for me, op, z, i in ((h, a, x, 0), (a, h, y, 1)):
                e = np.clip(z[0], -1.2, 1.2) - mean["pas"] - exp["pas"][i]; off["pas"][me] += k["pas"] * e; deff["pas"][op] -= k["pas"] * e
                if q[i]:
                    v = qb.setdefault(q[i], [k["qb_new"], 0]); v[1] += 1; v[0] += max(k["qb"], .5 / (v[1] + 4)) * e
                e = np.clip(z[1], -.6, .6) - mean["rush"] - exp["rush"][i]; off["rush"][me] += k["rush"] * e; deff["rush"][op] -= k["rush"] * e
            mean["pas"] += .002 * ((x[0] + y[0]) / 2 - mean["pas"]); mean["rush"] += .002 * ((x[1] + y[1]) / 2 - mean["rush"])
        for me, op, p, i, f in ((h, a, r.home_score, 0, hf), (a, h, r.away_score, 1, -hf)):
            e = p - f - mean["pts"] - exp["pts"][i]; off["pts"][me] += k["pts"] * e; deff["pts"][op] -= k["pts"] * e
        mean["pts"] += .003 * ((r.home_score + r.away_score) / 2 - mean["pts"])
    return pd.DataFrame(out)


def odds(g: pd.DataFrame) -> pd.DataFrame:
    """Kursy zamknięcia z nflverse: szansa gospodarza bez marży, handicap (dodatni = faworytem gospodarz) i suma."""
    dec = lambda m: np.where(m > 0, 1 + m / 100, 1 + 100 / m.abs()); h, a = dec(g["home_moneyline"]), dec(g["away_moneyline"])
    return pd.DataFrame({"game_id": g["game_id"], "o_home": h, "o_away": a, "market": (1 / h) / (1 / h + 1 / a), "spread": g["spread_line"], "line": g["total_line"]})
