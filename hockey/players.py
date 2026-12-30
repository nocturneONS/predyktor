"""Zakłady na zawodników NHL: gole, asysty, punkty i celne strzały (właściciel, 30.12.2026, 10:35). Źródło: MoneyPuck.com, statystyki zawodników mecz po meczu, za zgodą.

Średnia zawodnika z wcześniejszych meczów (nowsze ważą więcej), jego czas gry, jakość okazji i to, ile rywal oddaje. Z tego oczekiwana liczba i szansa powyżej każdej linii.
Zakład jest ważny tylko, gdy zawodnik zagra, więc model też liczy tylko mecze, w których był na lodzie. Kontuzji, zmian w składzie i bramkarza rywala model nie zna.

python -m hockey.players <folder z plikami MoneyPuck>        -> predykcje na mecze z oferty, forma do szczegółów typu, liczby do rozliczania
python -m hockey.players <folder z plikami MoneyPuck> exam   -> egzamin (hockey/players_report.json) i współczynniki (hockey/players_model.json); potrzebuje sezonów od 2019, raz w roku
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import nbinom, poisson
from sklearn.linear_model import PoissonRegressor
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from hockey.features import FIX
from nfl.players import FIXTURES, FORM, SAVE, key

VERSION = "nhl-players-v1"
# nazwa u nas -> (najmniejsza średnia, przy której bukmacherzy wystawiają linię; druga liczba, z której widać formę)
STATS = {"goals": (.12, "xg"), "assists": (.2, "points"), "points": (.3, "xg"), "shots": (1.2, "att")}
COLS = ["playerId", "season", "name", "gameId", "playerTeam", "opposingTeam", "home_or_away", "gameDate", "situation", "icetime", "I_F_goals", "I_F_primaryAssists", "I_F_secondaryAssists", "I_F_shotsOnGoal", "I_F_shotAttempts", "I_F_xGoals"]
FIRST, EXAM = 2020, 2024  # sezon wcześniejszy tylko rozgrzewa średnie; EXAM: pierwszy sezon, którego nie widziało strojenie
FAST, SLOW, MIN_GAMES, TOP = .12, .03, 10, 14
FEATURES = ["fast", "slow", "more", "toi", "opp", "home"]
REPORT, MODEL = (Path(__file__).resolve().parent / f for f in ("players_report.json", "players_model.json"))


def load(folder: Path) -> pd.DataFrame:
    files = sorted(folder.rglob("*.csv"))
    if not files: raise FileNotFoundError(f"brak plików CSV w {folder}")
    return table(pd.concat([d[d["situation"] == "all"] for d in (pd.read_csv(f, usecols=COLS, low_memory=False) for f in files)], ignore_index=True))


def table(d: pd.DataFrame) -> pd.DataFrame:
    """Jeden wiersz na mecz zawodnika, który był na lodzie."""
    d = d[(d["situation"] == "all") & (d["icetime"] > 0)].drop_duplicates(["gameId", "playerId"]); a = d["I_F_primaryAssists"] + d["I_F_secondaryAssists"]
    return pd.DataFrame({"game_id": d["gameId"], "player_id": d["playerId"], "name": d["name"], "k": d["name"].map(key), "season": d["season"], "day": pd.to_datetime(d["gameDate"].astype(str)), "team": d["playerTeam"].replace(FIX), "opp_team": d["opposingTeam"].replace(FIX), "home": (d["home_or_away"] == "HOME").astype(float),
                         "goals": d["I_F_goals"], "assists": a, "points": d["I_F_goals"] + a, "shots": d["I_F_shotsOnGoal"], "att": d["I_F_shotAttempts"], "xg": d["I_F_xGoals"], "toi": d["icetime"] / 60}).sort_values(["day", "game_id", "player_id"], kind="stable").reset_index(drop=True)


def build(t: pd.DataFrame, stat: str, ahead: pd.DataFrame | None = None) -> pd.DataFrame:
    """Cechy sprzed meczu. ahead: wiersze (zawodnik, przyszły mecz) do policzenia; y = NaN."""
    base = ["game_id", "player_id", "name", "k", "season", "day", "team", "opp_team", "home"]
    d = t[base].assign(y=t[stat].astype(float), v=t[STATS[stat][1]].astype(float), ice=t["toi"].astype(float))
    if ahead is not None and len(ahead): d = pd.concat([d, ahead[base].assign(y=np.nan, v=np.nan, ice=np.nan)], ignore_index=True)
    d = d.sort_values(["day", "game_id", "player_id"], kind="stable").reset_index(drop=True)
    # Ile rywal oddaje względem średniej ligi. Cały dzień naraz: mecz nie zna wyników z tego samego dnia.
    tot = d.groupby(["game_id", "day", "opp_team"], as_index=False)["y"].sum(min_count=1).sort_values(["day", "game_id"], kind="stable"); team, factor, lg = {}, {}, None
    for _, x in tot.groupby("day", sort=True):
        lg0 = lg if lg is not None else (x["y"].mean() if x["y"].notna().any() else 1.0)
        for g, o in zip(x["game_id"], x["opp_team"]): factor[g, o] = (team.get(o, lg0) + 1e-6) / (lg0 + 1e-6)
        for o, y in zip(x["opp_team"], x["y"]):
            if y == y: team[o] = team.get(o, lg0) * .95 + y * .05; lg = (lg if lg is not None else lg0) * .998 + y * .002
    d["opp"] = [factor[x] for x in zip(d["game_id"], d["opp_team"])]
    state: dict = {}; out = np.full((len(d), 5), np.nan)
    for i, (p, y, v, ice) in enumerate(zip(d["player_id"], d["y"], d["v"], d["ice"])):
        s = state.get(p)
        if s: out[i] = s
        if y != y: continue
        if s: r = max(SLOW, 1 / (s[4] + 1)); f = max(FAST, r); state[p] = [s[0] + f * (y - s[0]), s[1] + r * (y - s[1]), s[2] + r * (v - s[2]), s[3] + max(.2, r) * (ice - s[3]), s[4] + 1]
        else: state[p] = [y, y, v, ice, 1]
    d[["fast", "slow", "more", "toi", "n"]] = out; return d


def usable(d: pd.DataFrame, stat: str) -> pd.Series: return (d["n"] >= MIN_GAMES) & (.3 * d["fast"] + .7 * d["slow"] >= STATS[stat][0])


class Player:
    """Oczekiwana liczba z regresji Poissona; rozrzut większy niż u Poissona, jeśli tak było naprawdę."""

    def __init__(self, d: pd.DataFrame, stat: str):
        self.stat = stat; t = d[usable(d, stat) & d["y"].notna()]; self.m = make_pipeline(StandardScaler(), PoissonRegressor(alpha=1e-4, max_iter=1000)).fit(self.x(t), t["y"])
        scale, line = self.m[0], self.m[1]; self.c = [float(line.intercept_ - (line.coef_ * scale.mean_ / scale.scale_).sum()), *map(float, line.coef_ / scale.scale_)]
        mu = self.mean(t); self.extra = max(0.0, float((((t["y"] - mu) ** 2 - mu).sum()) / (mu ** 2).sum()))

    @classmethod
    def saved(cls, stat: str) -> "Player":
        """Gotowy model z repo: same współczynniki, bez danych zawodników. Dzięki temu codziennie pobieramy tylko dwa ostatnie sezony."""
        v = json.loads(MODEL.read_text())["stats"][stat]; m = cls.__new__(cls); m.stat, m.c, m.extra = stat, v["coef"], v["extra"]; return m

    @staticmethod
    def x(d: pd.DataFrame) -> np.ndarray:
        x = d[FEATURES].to_numpy(float).copy(); x[:, :5] = np.log(np.maximum(x[:, :5], .02)); return x

    def mean(self, d: pd.DataFrame) -> np.ndarray: return np.clip(np.exp(self.c[0] + self.x(d) @ np.array(self.c[1:])), .02, 12)

    def over(self, mu, line) -> np.ndarray:
        mu, k = np.asarray(mu, float), np.floor(line); p = poisson.sf(k, mu) if self.extra < 1e-3 else nbinom.sf(k, 1 / self.extra, 1 / (1 + self.extra * mu)); return np.clip(p, .001, .999)


def level(d: pd.DataFrame, m: Player, days: int = 60) -> np.ndarray:
    """Poziom ligi: ile naprawdę było wobec oczekiwanego w 60 poprzednich dniach gry. Liga strzela coraz rzadziej, a współczynniki pochodzą z dawnych sezonów."""
    ok = usable(d, m.stat) & d["y"].notna(); q = d[ok]; g = pd.DataFrame({"day": q["day"], "y": q["y"], "mu": m.mean(q)}).groupby("day").sum().rolling(days, min_periods=10).sum()
    f = (g["y"] / g["mu"]).clip(.9, 1.1); i = f.index.searchsorted(d["day"].to_numpy(), side="left") - 1  # tylko dni przed meczem
    return np.where(i >= 0, f.fillna(1.0).to_numpy()[np.maximum(i, 0)], 1.0) if len(f) else np.ones(len(d))


def exam(t: pd.DataFrame) -> dict:
    """Uczenie tylko na wcześniejszych sezonach. Linia próbna: średnia zawodnika sprowadzona do połówki, jak u bukmachera; dla porównania sama średnia zawodnika bez modelu."""
    out = {"tuned_on": f"{FIRST}-{EXAM - 1}", "exam_since": EXAM, "last_game": str(t["day"].max().date()), "stats": {}}
    for stat in STATS:
        d = build(t, stat); d = d[d["season"] >= FIRST]; res = {}
        for part, years in (("tuning", range(FIRST + 1, EXAM)), ("exam", range(EXAM, int(d["season"].max()) + 1))):
            P, B, Y, E1, E2 = [], [], [], [], []
            for y in years:
                m = Player(d[d["season"] < y], stat); near = d[d["season"].isin([y - 1, y])]; q = near.assign(level=level(near, m)); q = q[(q["season"] == y) & usable(q, stat)]
                if not len(q): continue
                mu = m.mean(q) * q["level"].to_numpy(); avg = np.maximum(q["slow"].to_numpy(), .02); line = np.floor(avg) + .5; real = q["y"].to_numpy(); P.append(m.over(mu, line)); B.append(np.clip(poisson.sf(np.floor(line), avg), .001, .999)); Y.append(real > line); E1.append(abs(real - mu)); E2.append(abs(real - avg))
            P, B, Y = np.concatenate(P), np.concatenate(B), np.concatenate(Y).astype(float); ll = lambda p: round(float(-np.where(Y == 1, np.log(p), np.log(1 - p)).mean()), 4); side, hit = np.maximum(P, 1 - P), np.where(P >= .5, Y, 1 - Y)
            res[part] = {"players": len(Y), "error": [round(float(np.concatenate(e).mean()), 3) for e in (E1, E2)], "logloss": ll(P), "average_only": ll(B),
                         "over": [round(float(P.mean()), 3), round(float(Y.mean()), 3)], "calibration": [{"said": round(float(side[j].mean()), 3), "happened": round(float(hit[j].mean()), 3), "n": int(j.sum())} for a, b in ((.5, .55), (.55, .6), (.6, .65), (.65, .7), (.7, .8), (.8, 1.01)) if (j := (side >= a) & (side < b)).any()]}
        out["stats"][stat] = res
    return out


def upcoming(t: pd.DataFrame, fixtures: list[tuple]) -> pd.DataFrame:
    """Zawodnicy, którzy grali w jednym z trzech ostatnich meczów drużyny i nadal w niej są. Mecz, który jest już w statystykach, odpada."""
    now = t[t["season"] == t["season"].max()]; played = set(zip(now["day"], now["team"], now["opp_team"])); club = now.drop_duplicates("player_id", keep="last").set_index("player_id")["team"]; rows = []
    for i, (home, away, start) in enumerate(fixtures):
        day = pd.Timestamp(start).tz_convert("America/New_York").tz_localize(None).normalize()
        if (day, home, away) in played: continue
        for team, opp, at in ((home, away, 1.0), (away, home, 0.0)):
            mine = now[now["team"] == team]; last = mine.drop_duplicates("game_id")["game_id"].tail(3)
            for r in mine[mine["game_id"].isin(last)].drop_duplicates("player_id", keep="last").itertuples():
                if club[r.player_id] == team: rows.append(dict(game_id=10 ** 12 + i, player_id=r.player_id, name=r.name, k=r.k, season=r.season, day=day, team=team, opp_team=opp, home=at, start=pd.Timestamp(start).isoformat(), home_team=home, away_team=away))
    return pd.DataFrame(rows)


def predictions(t: pd.DataFrame, ahead: pd.DataFrame) -> list[dict]:
    out = []; double = {x for x, n in ahead.groupby(["game_id", "k"]).size().items() if n > 1}; where = ahead.set_index(["game_id", "player_id"])[["start", "home_team", "away_team"]]  # dwóch o tym samym nazwisku: nie zgadujemy
    for stat in STATS:
        d = build(t, stat, ahead); m = Player.saved(stat); d["level"] = level(d, m); q = d[d["y"].isna() & usable(d, stat)]
        for r, mu in zip(q.itertuples(), m.mean(q) * q["level"] if len(q) else []):
            if (r.game_id, r.k) in double: continue
            w = where.loc[(r.game_id, r.player_id)]; p = [round(float(v), 4) for v in m.over(mu, np.arange(TOP) + .5)]; p = p[:max(4, sum(v >= .01 for v in p) + 1)]
            out.append(dict(sport="nhl", model=VERSION, home=w["home_team"], away=w["away_team"], game_day=r.day.date().isoformat(), start_at=w["start"], player=r.k, stat=stat, name=r.name, team=r.team, mean=round(float(mu), 3), x0=.5, step=1.0, over_p=p))
    return out


def form(t: pd.DataFrame) -> list[dict]:
    """Mecze tego sezonu od najnowszego: [dzień, rywal, u siebie, gole, asysty, punkty, celne strzały, minuty]. Nazwisko, które ma dwóch zawodników, pomijamy."""
    now = t[t["season"] == t["season"].max()]; seen: dict[str, list] = {}
    for _, g in now.groupby("player_id"):
        if len(g) < 3: continue
        last = g.iloc[-1]; rows = [[r["day"].date().isoformat(), r["opp_team"], int(r["home"]), int(r["goals"]), int(r["assists"]), int(r["points"]), int(r["shots"]), round(float(r["toi"]), 1)] for r in g.iloc[::-1].to_dict("records")]
        seen.setdefault(last["k"], []).append(dict(sport="nhl", key=last["k"], name=last["name"], team=last["team"], last=rows[0][0], stats={"n": len(rows), "games": rows}))
    return [v[0] for v in seen.values() if len(v) == 1 and len(v[0]["key"]) >= 3]


def numbers(t: pd.DataFrame, days: int = 21) -> list[dict]:
    """Liczby zawodników z ostatnich meczów do rozliczania. Dwóch o tym samym nazwisku w jednym meczu: decyduje admin."""
    r = t[t["day"] >= t["day"].max() - pd.Timedelta(days=days)]; r = r[~r.duplicated(["game_id", "k"], keep=False)]; out = []
    for _, g in r.groupby("game_id"):
        h = g[g["home"] == 1]
        if len(h) and len(h) < len(g): out.append(dict(home=h["team"].iloc[0], away=h["opp_team"].iloc[0], day=h["day"].iloc[0].date().isoformat(), players={x.k: {s: int(getattr(x, s)) for s in STATS} for x in g.itertuples()}))
    return out


PLAYERS = """UPDATE public.us_results u SET players = x.players, fetched_at = now() FROM jsonb_to_recordset(%s::jsonb) AS x(home text, away text, day date, players jsonb)
  WHERE u.league = 'nhl' AND u.home = x.home AND u.away = x.away AND abs(extract(epoch FROM u.start_at - ((x.day + time '19:00') AT TIME ZONE 'America/New_York'))) < 43200 AND u.players IS DISTINCT FROM x.players"""


def main(folder: Path, mode: str = "") -> None:
    t = load(folder)
    if mode == "exam":
        r = exam(t); REPORT.write_text(json.dumps(r, indent=1) + "\n"); print("REPORT", json.dumps(r)); out = {}
        for stat in STATS: d = build(t, stat); m = Player(d[d["season"] >= FIRST], stat); out[stat] = {"coef": [round(v, 6) for v in m.c], "extra": round(m.extra, 5)}
        v = {"model": VERSION, "features": FEATURES, "trained_to": str(t["day"].max().date()), "stats": out}; MODEL.write_text(json.dumps(v, indent=1) + "\n"); print("MODEL", json.dumps(v)); return
    import psycopg

    from basketball.results import MOVE, SETTLE
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c: fixtures = c.execute(FIXTURES.replace("nfl_matches", "nhl_matches")).fetchall()
    ahead = upcoming(t, fixtures); rows, players, done = predictions(t, ahead) if len(ahead) else [], form(t), numbers(t)
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c, c.cursor() as cur:
        saved = cur.execute(SAVE, (json.dumps(rows, allow_nan=False),)).rowcount; cur.execute(FORM, (json.dumps(players),)); changed = cur.execute(PLAYERS, (json.dumps(done),)).rowcount
        cur.execute(MOVE.format("nhl")); settled = cur.execute(SETTLE.format("nhl")).rowcount
    print(f"NHL, zawodnicy {VERSION}: mecze w ofercie {len(fixtures)}, predykcje {saved}, zawodnicy z formą {len(players)}, liczby z meczów zmienione {changed}, mecze z typami rozliczone {settled}, statystyki do {t['day'].max():%Y-%m-%d}")


if __name__ == "__main__":
    main(Path(sys.argv[1]), *sys.argv[2:3])
