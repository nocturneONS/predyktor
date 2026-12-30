"""Zakłady na zawodników NFL: ile jardów, przyjęć, biegów i podań da zawodnik (właściciel, 30.12.2026, 9:44). Źródło: nflverse (CC BY 4.0).

Średnia zawodnika z jego wcześniejszych meczów (nowsze ważą więcej) poprawiona o to, ile rywal oddaje, i o spodziewany wynik drużyny. Do tego rozrzut taki, jaki naprawdę mieli zawodnicy o podobnej średniej.
Z tego jest szansa powyżej każdej linii. Zakład jest ważny tylko, gdy zawodnik zagra, więc model też liczy tylko mecze, w których był na boisku.
Kontuzji i zmian roli przed meczem model nie zna; zawodnik z raportem „Out” albo „Doubtful” nie dostaje predykcji.

python -m nfl.players        -> predykcje na mecze z oferty (public.player_predictions) i forma do szczegółów typu (public.player_form)
python -m nfl.players exam   -> egzamin i raport nfl/players_report.json
"""
from __future__ import annotations

import io
import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from standings.nfl import MOVED

VERSION = "nfl-players-v1"
BASE = "https://github.com/nflverse/nflverse-data/releases/download"
# nazwa u nas -> (kolumna, najmniejsza średnia, przy której bukmacherzy wystawiają linię, krok siatki)
STATS = {"pass_yds": ("passing_yards", 120, 10), "pass_cmp": ("completions", 10, 1), "pass_att": ("attempts", 15, 1), "pass_td": ("passing_tds", .7, 1),
         "rush_yds": ("rushing_yards", 10, 3), "carries": ("carries", 4, 1), "rec_yds": ("receiving_yards", 10, 3), "rec": ("receptions", 1.3, 1)}
USE = ["attempts", "carries", "targets"]
FIRST, EXAM = 2020, 2024  # 2019 tylko rozgrzewa średnie; EXAM: pierwszy sezon, którego nie widziało strojenie
FAST, SLOW = .28, .09
REPORT = Path(__file__).resolve().parent / "players_report.json"
MIN_GAMES = 4
FEATURES = ["fast", "slow", "last", "opp", "implied", "spread", "home", "vol"]


def key(name: str) -> str:
    """Ten sam klucz co w kursach (workers/shared/players.ts): posortowane człony bez dopisków."""
    n = re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", str(name).lower().replace("ł", "l").replace("ı", "i")).encode("ascii", "ignore").decode())
    return " ".join(sorted(x for x in n.split() if x not in ("jr", "sr", "ii", "iii", "iv")))


def fetch(years, folder: Path | None = None) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """(statystyki zawodników, obecność na boisku, terminarz)."""
    import requests

    def get(name: str, local: str) -> pd.DataFrame:
        if folder: return pd.read_csv(folder / local, low_memory=False)
        r = requests.get(f"{BASE}/{name}", timeout=120); r.raise_for_status(); return pd.read_csv(io.BytesIO(r.content), low_memory=False)
    p = pd.concat([get(f"stats_player/stats_player_week_{y}.csv", f"p{y}.csv") for y in years], ignore_index=True)
    s = pd.concat([get(f"snap_counts/snap_counts_{y}.csv", f"s{y}.csv") for y in years], ignore_index=True)
    return p, s, get("schedules/games.csv", "games.csv")


def table(p: pd.DataFrame, s: pd.DataFrame) -> pd.DataFrame:
    """Jeden wiersz na mecz zawodnika ofensywnego, który był na boisku; bez dotknięcia piłki są zera."""
    cols = [c for c, _, _ in STATS.values()]
    p = p[p["position"].isin(["QB", "RB", "FB", "WR", "TE"])].copy(); p["k"] = p["player_display_name"].map(key)
    for c in ("team", "opponent_team"): p[c] = p[c].replace(MOVED)
    p[cols + ["targets"]] = p[cols + ["targets"]].fillna(0); p = p.drop_duplicates(["game_id", "player_id"])
    s = s[(s["offense_snaps"] > 0) & s["position"].isin(["QB", "RB", "FB", "WR", "TE"])].copy(); s["k"] = s["player"].map(key); s["team"] = s["team"].replace(MOVED); s["opponent"] = s["opponent"].replace(MOVED)
    who = p.groupby(["k", "team"])["player_id"].agg(lambda v: v.iloc[-1] if v.nunique() == 1 else None).dropna()
    s["player_id"] = [who.get(x) for x in zip(s["k"], s["team"])]
    s = s.dropna(subset=["player_id"]).drop_duplicates(["game_id", "player_id"]); have = set(zip(p["game_id"], p["player_id"]))
    zero = s[[(g, i) not in have for g, i in zip(s["game_id"], s["player_id"])]]
    z = pd.DataFrame({"game_id": zero["game_id"], "player_id": zero["player_id"], "player_display_name": zero["player"], "k": zero["k"], "position": zero["position"], "season": zero["season"], "week": zero["week"], "team": zero["team"], "opponent_team": zero["opponent"]})
    on = s[["game_id", "player_id"]].assign(on=1); played = p.merge(on, how="left", on=["game_id", "player_id"]); played = played[(played["on"] == 1) | (played[USE].sum(axis=1) > 0)]
    keep = ["game_id", "player_id", "player_display_name", "k", "position", "season", "week", "team", "opponent_team", *cols, "targets"]
    return pd.concat([played[keep], z.reindex(columns=keep)], ignore_index=True).fillna({c: 0 for c in cols + ["targets"]}).rename(columns={"player_display_name": "name", "opponent_team": "opp"})


def schedule(games: pd.DataFrame) -> pd.DataFrame:
    """Dla każdej drużyny: dzień, gospodarz, spodziewane punkty z linii bukmacherów (nflverse)."""
    g = games.copy()
    for c in ("home_team", "away_team"): g[c] = g[c].replace(MOVED)
    a = pd.DataFrame({"game_id": g["game_id"], "team": g["home_team"], "opp": g["away_team"], "home": 1.0, "spread": g["spread_line"], "total": g["total_line"]})
    b = pd.DataFrame({"game_id": g["game_id"], "team": g["away_team"], "opp": g["home_team"], "home": 0.0, "spread": -g["spread_line"], "total": g["total_line"]})
    d = pd.concat([a, b]).merge(g[["game_id", "gameday", "season", "week"]], on="game_id"); d["implied"] = (d["total"] + d["spread"]) / 2
    return d


def build(t: pd.DataFrame, sch: pd.DataFrame, stat: str, ahead: pd.DataFrame | None = None) -> pd.DataFrame:
    """Cechy sprzed meczu. ahead: wiersze (zawodnik, przyszły mecz) do policzenia; y = NaN."""
    col = STATS[stat][0]; vol = {"pass_yds": "attempts", "pass_cmp": "attempts", "pass_att": "attempts", "pass_td": "attempts", "rush_yds": "carries", "carries": "carries"}.get(stat, "targets")
    d = t[["game_id", "player_id", "name", "k", "position", "team", "opp"]].assign(y=t[col].astype(float), v=t[vol].astype(float))
    if ahead is not None: d = pd.concat([d, ahead.assign(y=np.nan, v=np.nan)], ignore_index=True)
    d = d.merge(sch[["game_id", "team", "home", "spread", "implied", "gameday", "season"]], on=["game_id", "team"]).sort_values(["gameday", "game_id", "player_id"], kind="stable").reset_index(drop=True)
    # Ile rywal oddaje w tej statystyce całej drużynie, względem średniej ligi; najpierw suma na mecz, potem średnia ważona z wcześniejszych meczów.
    tot = d.groupby(["game_id", "gameday", "opp"], as_index=False)["y"].sum(min_count=1).sort_values(["gameday", "game_id"], kind="stable"); league, allowed, lg = {}, {}, None
    for _, day in tot.groupby("gameday", sort=True):  # cały dzień naraz: mecz nie może znać wyników z tego samego dnia
        lg0 = lg if lg is not None else (day["y"].mean() if day["y"].notna().any() else 1.0)
        for g, o in zip(day["game_id"], day["opp"]): allowed[g, o] = (league.get(o, lg0) + 1e-6) / (lg0 + 1e-6)
        for o, y in zip(day["opp"], day["y"]):
            if y == y: league[o] = league.get(o, lg0) * .9 + y * .1; lg = (lg if lg is not None else lg0) * .995 + y * .005
    d["opp"] = [allowed[x] for x in zip(d["game_id"], d["opp"])]
    f, s, w, last, n, out = {}, {}, {}, {}, {}, np.full((len(d), 5), np.nan)
    for i, (p, y, v) in enumerate(zip(d["player_id"], d["y"], d["v"])):
        if p in f: out[i] = f[p], s[p], last[p], w[p], n[p]
        if y == y:
            if p in f: f[p] += FAST * (y - f[p]); s[p] += max(SLOW, 1 / (n[p] + 1)) * (y - s[p]); w[p] += FAST * (v - w[p]); n[p] += 1
            else: f[p] = s[p] = y; w[p] = v; n[p] = 1
            last[p] = y
    d[["fast", "slow", "last", "vol", "n"]] = out; d[["implied", "spread"]] = d[["implied", "spread"]].fillna({"implied": 22.5, "spread": 0}); return d


def usable(d: pd.DataFrame, stat: str) -> pd.Series:
    return (d["n"] >= MIN_GAMES) & (.5 * d["fast"] + .5 * d["slow"] >= STATS[stat][1])


class Player:
    """Średnia z regresji i rozrzut z reszt: iloraz wynik / średnia u zawodników o podobnej średniej."""

    def __init__(self, d: pd.DataFrame, stat: str):
        self.stat = stat; t = d[usable(d, stat) & d["y"].notna()]; self.m = make_pipeline(StandardScaler(), Ridge(20)).fit(self.x(t), t["y"])
        mu = self.mean(t); self.mu, self.r = np.sort(mu), (t["y"].to_numpy() / mu)[np.argsort(mu, kind="stable")]

    def x(self, d: pd.DataFrame) -> np.ndarray:
        x = d[FEATURES].to_numpy(float).copy(); x[:, 3] = x[:, 3] * (.5 * x[:, 0] + .5 * x[:, 1]); return x

    def mean(self, d: pd.DataFrame) -> np.ndarray: return np.maximum(self.m.predict(self.x(d)), .3 * STATS[self.stat][1])

    def over(self, mu: float, lines: np.ndarray) -> np.ndarray:
        i = np.searchsorted(self.mu, mu); k = max(250, len(self.mu) // 8); a = int(np.clip(i - k // 2, 0, max(0, len(self.mu) - k))); y = self.r[a:a + k] * mu
        # Liczby całkowite (przyjęcia, przyłożenia) wygładzamy, bo iloraz nie trafia w pełne wartości.
        h = .5 if STATS[self.stat][2] == 1 else .06 * mu; z = (y[None] - lines[:, None]) / max(h, 1e-6); return np.clip((1 / (1 + np.exp(-1.7 * np.clip(z * 1.5, -30, 30)))).mean(1), .001, .999)


def exam(t: pd.DataFrame, sch: pd.DataFrame) -> dict:
    """Uczenie tylko na wcześniejszych sezonach. Linia próbna to mediana naszego uproszczonego oczekiwania: średnia zawodnika sprowadzona do połówki, jak u bukmachera."""
    out = {"tuned_on": f"{FIRST}-{EXAM - 1}", "exam_since": EXAM, "last_game": str(sch[sch["game_id"].isin(t["game_id"])]["gameday"].max()), "stats": {}}
    for stat in STATS:
        d = build(t, sch, stat); d = d[d["season"] >= FIRST]; res = {}
        for part, years in (("tuning", range(FIRST + 1, EXAM)), ("exam", range(EXAM, int(d["season"].max()) + 1))):
            P, Y, L, E1, E2, base = [], [], [], [], [], []
            for y in years:
                m = Player(d[d["season"] < y], stat); q = d[(d["season"] == y) & usable(d, stat)]; mu = m.mean(q); naive = (.5 * q["fast"] + .5 * q["slow"]).to_numpy(); E1 += list(abs(q["y"] - mu)); E2 += list(abs(q["y"] - naive))
                for mean, avg, real in zip(mu, naive, q["y"]):
                    for shift in (.8, .95, 1.1):  # trzy linie wokół średniej zawodnika
                        line = np.floor(avg * shift) + .5; P.append(m.over(mean, np.array([line]))[0]); Y.append(real > line); base.append(shift)
            P, Y, base = np.array(P), np.array(Y, float), np.array(base); ll = lambda p: round(float(-np.where(Y == 1, np.log(p), np.log(1 - p)).mean()), 4)
            flat = np.zeros(len(Y))
            for b in (.8, .95, 1.1): flat[base == b] = np.clip(Y[base == b].mean(), .01, .99)
            side = np.maximum(P, 1 - P); hit = np.where(P >= .5, Y, 1 - Y)
            res[part] = {"players": len(E1), "error": [round(float(np.mean(E1)), 2), round(float(np.mean(E2)), 2)], "logloss": ll(P), "no_knowledge": ll(flat),
                         "calibration": [{"said": round(float(side[j].mean()), 3), "happened": round(float(hit[j].mean()), 3), "n": int(j.sum())} for a, b in ((.5, .55), (.55, .6), (.6, .65), (.65, .7), (.7, .8), (.8, 1.01)) if (j := (side >= a) & (side < b)).any()]}
        out["stats"][stat] = res
    return out


GRID = 60


def grid(m: Player, mu: float) -> tuple[float, float, list[float]]:
    """Szanse powyżej linii od 0,5 co krok, do miejsca, w którym zostaje mniej niż 2%."""
    step = STATS[m.stat][2]; lines = .5 + step * np.arange(GRID if step > 1 else 75); p = np.minimum.accumulate(m.over(mu, lines)); last = int(np.argmax(p < .02)) if (p < .02).any() else len(p) - 1
    return .5, float(step), [round(float(v), 4) for v in p[:max(last, 3) + 1]]


def ruled_out(year: int, folder: Path | None = None) -> set[tuple[int, str]]:
    """(kolejka, zawodnik) z ostatnim raportem „Out” albo „Doubtful”. Brak pliku = nikogo nie skreślamy."""
    import requests
    try:
        if folder: d = pd.read_csv(folder / "inj.csv", low_memory=False)
        else: r = requests.get(f"{BASE}/injuries/injuries_{year}.csv", timeout=60); r.raise_for_status(); d = pd.read_csv(io.BytesIO(r.content), low_memory=False)
        d = d[d["report_status"].isin(["Out", "Doubtful"])]; return set(zip(d["week"].astype(int), d["gsis_id"]))
    except Exception as e: print(f"::warning::NFL: raport kontuzji niedostępny ({type(e).__name__})"); return set()


def upcoming(t: pd.DataFrame, sch: pd.DataFrame, fixtures: list[tuple], out: set) -> pd.DataFrame:
    """Zawodnicy drużyn z oferty, którzy grali w jednym z trzech ostatnich meczów swojej drużyny. fixtures: (gospodarz, gość, start)."""
    season = int(t["season"].max()); played = set(t["game_id"]); rows = []; now = t[t["season"] == season]
    for home, away, start in fixtures:
        day = pd.Timestamp(start).tz_convert("America/New_York").date().isoformat(); g = sch[(sch["gameday"] == day) & (sch["team"] == home) & (sch["opp"] == away) & (sch["home"] == 1)]
        if len(g) != 1 or g["game_id"].iloc[0] in played: continue
        gid, week = g["game_id"].iloc[0], int(g["week"].iloc[0])
        for team, opp in ((home, away), (away, home)):
            mine = now[now["team"] == team]; last = sorted(mine["week"].unique())[-3:]
            for r in mine[mine["week"].isin(last)].drop_duplicates("player_id", keep="last").itertuples():
                # Zmienił klub po tym meczu albo jest skreślony w raporcie: bez predykcji.
                if now[now["player_id"] == r.player_id].sort_values("week")["team"].iloc[-1] != team or (week, r.player_id) in out: continue
                rows.append(dict(game_id=gid, player_id=r.player_id, name=r.name, k=r.k, position=r.position, team=team, opp=opp, start=pd.Timestamp(start).isoformat(), home_team=home, away_team=away, day=day))
    return pd.DataFrame(rows)


def predictions(t: pd.DataFrame, sch: pd.DataFrame, ahead: pd.DataFrame) -> list[dict]:
    out = []; double = {(g, k) for (g, k), n in ahead.groupby(["game_id", "k"]).size().items() if n > 1}  # dwóch o tym samym nazwisku: nie zgadujemy
    where = ahead.set_index(["game_id", "player_id"])[["start", "home_team", "away_team", "day"]]
    for stat in STATS:
        d = build(t, sch, stat, ahead[["game_id", "player_id", "name", "k", "position", "team", "opp"]]); m = Player(d[d["season"] >= FIRST], stat)
        # Rozgrywający: tylko ten, który ostatnio podawał. Zmiennik ma za mało prób, więc odpada na progu.
        q = d[d["y"].isna() & usable(d, stat)]; q = q[(q["position"] == "QB") == stat.startswith("pass")] if stat.startswith("pass") else q
        for r, mu in zip(q.itertuples(), m.mean(q) if len(q) else []):
            if (r.game_id, r.k) in double: continue
            w = where.loc[(r.game_id, r.player_id)]; x0, step, p = grid(m, float(mu))
            out.append(dict(sport="nfl", model=VERSION, home=w["home_team"], away=w["away_team"], game_day=w["day"], start_at=w["start"], player=r.k, stat=stat, name=r.name, team=r.team, mean=round(float(mu), 2), x0=x0, step=step, over_p=p))
    return out


def form(t: pd.DataFrame, sch: pd.DataFrame) -> list[dict]:
    """Mecze tego sezonu od najnowszego: [dzień, rywal, u siebie, jardy podaniami, celne podania, próby, podania na przyłożenie, jardy biegiem, biegi, jardy po przyjęciu, przyjęcia, podania do niego]."""
    now = t[t["season"] == t["season"].max()].merge(sch[["game_id", "team", "home", "gameday"]], on=["game_id", "team"]).sort_values("gameday"); cols = [c for c, _, _ in STATS.values()] + ["targets"]; seen: dict[str, list] = {}
    # Kto w sezonie ani razu nie miał ważnej roli, tego bukmacherzy nie wystawiają.
    for _, g in now.groupby("player_id"):
        if g[USE].sum().sum() < 8: continue
        rows = [[r["gameday"], r["opp"], int(r["home"]), *(int(r[c]) for c in cols)] for r in g.iloc[::-1].to_dict("records")]; last = g.iloc[-1]
        seen.setdefault(last["k"], []).append(dict(sport="nfl", key=last["k"], name=last["name"], team=last["team"], last=last["gameday"], stats={"n": len(rows), "games": rows}))
    return [v[0] for v in seen.values() if len(v) == 1 and len(v[0]["key"]) >= 3]


FIXTURES = """SELECT home, away, min(start_at) FROM public.nfl_matches WHERE start_at > now() AND provider IN (SELECT provider FROM public.bookmakers WHERE country = 'pl' AND active) GROUP BY home, away, (start_at AT TIME ZONE 'America/New_York')::date"""
SAVE = """INSERT INTO public.player_predictions AS p (sport, model, home, away, game_day, start_at, player, stat, name, team, mean, x0, step, over_p)
  SELECT x.sport, x.model, x.home, x.away, x.game_day, x.start_at, x.player, x.stat, x.name, x.team, x.mean, x.x0, x.step, ARRAY(SELECT v::real FROM jsonb_array_elements_text(x.over_p) v)
  FROM jsonb_to_recordset(%s::jsonb) AS x(sport text, model text, home text, away text, game_day date, start_at timestamptz, player text, stat text, name text, team text, mean real, x0 real, step real, over_p jsonb) WHERE x.start_at > now()
  ON CONFLICT (sport, model, home, away, game_day, player, stat) DO UPDATE SET start_at = excluded.start_at, name = excluded.name, team = excluded.team, mean = excluded.mean, x0 = excluded.x0, step = excluded.step, over_p = excluded.over_p, predicted_at = now() WHERE p.start_at > now()"""
FORM = """INSERT INTO public.player_form AS f (sport, key, name, team, last_game, stats, updated_at) SELECT x.sport, x.key, x.name, x.team, x.last, x.stats, now() FROM jsonb_to_recordset(%s::jsonb) AS x(sport text, key text, name text, team text, last date, stats jsonb)
  ON CONFLICT (sport, key) DO UPDATE SET name = excluded.name, team = excluded.team, last_game = excluded.last_game, stats = excluded.stats, updated_at = now()"""


def main() -> None:
    now = datetime.now(timezone.utc); season = now.year if now.month > 8 else now.year - 1
    p, s, g = fetch(range(FIRST - 1, season + 1)); t, sch = table(p, s), schedule(g)
    if sys.argv[1:] == ["exam"]: r = exam(t, sch); REPORT.write_text(json.dumps(r, indent=1) + "\n"); print(json.dumps(r)); return
    import psycopg
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c: fixtures = c.execute(FIXTURES).fetchall()
    ahead = upcoming(t, sch, fixtures, ruled_out(season)); rows, players = predictions(t, sch, ahead) if len(ahead) else [], form(t, sch)
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c, c.cursor() as cur:
        cur.execute(SAVE, (json.dumps(rows, allow_nan=False),)); n = cur.rowcount; cur.execute(FORM, (json.dumps(players),))
    print(f"NFL, zawodnicy {VERSION}: mecze w ofercie {len(fixtures)}, predykcje {n}, zawodnicy z formą {len(players)}, statystyki do {t.merge(sch[['game_id', 'gameday']].drop_duplicates(), on='game_id')['gameday'].max()}")


if __name__ == "__main__":
    main()
