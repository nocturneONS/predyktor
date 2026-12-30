"""Model Formuły 1 v1: szansa kierowcy na miejsce w pierwszej 2, 3, 4, 5, 6, 8 i 10 oraz na wyższe miejsce niż rywal, w wyścigu i w kwalifikacjach. Źródło: F1DB (CC BY 4.0).

Siła = ocena kierowcy + ocena zespołu, poprawiane po każdym wyścigu z kolejności na mecie i w kwalifikacjach. Potem 20 tysięcy losowań wyścigu, z ryzykiem nieukończenia według zespołu.
Predykcja powstaje przed weekendem, bez wiedzy o treningach i kwalifikacjach. Zwycięzcy, pole position i najszybszego okrążenia nie podajemy: w egzaminie faworyt modelu wygrywał za rzadko.

python -m f1.model        -> predykcja najbliższego wyścigu (zapis do public.f1_predictions)
python -m f1.model exam   -> egzamin i raport f1/report.json
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from scipy.stats import norm

from standings.f1 import REPO, load

VERSION = "f1-v1"
FIRST, TESTED, EXAM = 2005, 2012, 2024  # dane od; ocena od; sezony, których nie widziało strojenie
K = dict(driver=.08, team=.05, new_rules=.3, new_year=.8, noise=.65, race=.7, scale=1.3)
RULES = {2009, 2014, 2022, 2026}  # sezony z nowymi przepisami: różnice między zespołami w dużej części znikają
PLACES = {"top2": 2, "podium": 3, "top4": 4, "top5": 5, "top6": 6, "top8": 8, "top10": 10}
QUALI = .7  # rozrzut w kwalifikacjach; dobrany na sezonach 2012–2023
REPORT = Path(__file__).resolve().parent / "report.json"
HORIZON = timedelta(days=100)  # pierwszy wyścig sezonu ma kursy na wiele tygodni wcześniej
SAVE = """INSERT INTO public.f1_predictions AS p (season, race, model, market, runner, p, start_at)
  SELECT x.season, x.race, x.model, x.market, x.runner, x.p, r.start_at FROM jsonb_to_recordset(%s::jsonb) AS x(season int, race text, model text, market text, runner text, p real) JOIN public.f1_races r ON r.season = x.season AND r.race = x.race WHERE r.start_at > now()
  ON CONFLICT (season, race, model, market, runner) DO UPDATE SET p = excluded.p, start_at = excluded.start_at, predicted_at = now() WHERE p.start_at > now()"""


def read(seasons: Path, first: int = FIRST) -> tuple[list[dict], list[dict]]:
    """Wyścigi z wynikiem po kolei i te, które dopiero będą."""
    done, soon = [], []
    for s in sorted(p for p in seasons.iterdir() if p.name.isdigit() and int(p.name) >= first):
        for d in sorted((s / "races").iterdir()):
            meta = load(d / "race.yml")
            if not meta: continue
            r = {"season": int(s.name), "race": meta["grandPrixId"], "round": int(meta["round"])}; rows = load(d / "race-results.yml")
            if not rows: soon.append(r | {"start": datetime.fromisoformat(f"{meta['date']}T{meta.get('time') or '13:00'}").replace(tzinfo=timezone.utc), "cars": entrants(load(s / "entrants.yml"), int(meta["round"]))}); continue
            place = lambda v: int(v) if str(v).isdigit() else None; q = {x["driverId"]: place(x["position"]) for x in load(d / "qualifying-results.yml")}
            done.append(r | {"cars": [(x["driverId"], x["constructorId"]) for x in rows if x["position"] not in OUT], "finish": [place(x["position"]) for x in rows if x["position"] not in OUT], "quali": [q.get(x["driverId"]) for x in rows if x["position"] not in OUT]})
    return done, soon


OUT = ("DNS", "DNQ", "DNPQ", "DNP", "WD", "EX")


def entrants(teams: list[dict], round_no: int) -> list[tuple[str, str]]:
    """Kierowcy zgłoszeni do wyścigu; bez rezerwowych. Puste „rounds” = cały sezon."""
    def on(v) -> bool:
        if not v: return True
        for part in str(v).replace(";", ",").split(","):
            a, _, b = part.strip().partition("-")
            if a.isdigit() and int(a) <= round_no <= int(b or a): return True
        return False
    return [(d["driverId"], t["constructorId"]) for t in teams for d in t.get("drivers") or [] if str(d.get("testDriver", "false")).lower() != "true" and on(d.get("rounds"))]


class Strength:
    def __init__(self, k: dict = K):
        self.k, self.driver, self.team, self.out, self.league, self.season = k, {}, {}, {}, .12, None

    def year(self, season: int) -> None:
        if self.season is not None and season != self.season:
            if season in RULES: self.team = {t: v * self.k["new_rules"] for t, v in self.team.items()}
            self.driver = {d: v * self.k["new_year"] for d, v in self.driver.items()}
        self.season = season

    def of(self, cars: list[tuple[str, str]]) -> tuple[np.ndarray, np.ndarray]:
        s = np.array([self.driver.get(d, -.4) + self.team.get(t, -.6) for d, t in cars])
        return s - s.mean(), np.clip([.5 * self.league + .5 * self.out.get(t, self.league) for _, t in cars], .02, .5)

    def learn(self, r: dict) -> None:
        s, _ = self.of(r["cars"]); n = len(s); seen, weight = np.zeros(n), np.zeros(n)
        for places, w in ((r["finish"], self.k["race"]), (r["quali"], 1 - self.k["race"])):
            order = sorted((p, i) for i, p in enumerate(places) if p); m = len(order)
            if m < 6: continue
            level = np.mean([s[i] for _, i in order])
            for pos, (_, i) in enumerate(order): seen[i] += w * (self.k["scale"] * norm.ppf(1 - (pos + .6) / (m + .2)) + level); weight[i] += w
        for i, (d, t) in enumerate(r["cars"]):
            if weight[i]:
                e = seen[i] / weight[i] - s[i]; e *= min(1.0, weight[i])
                self.driver[d] = self.driver.get(d, -.4) + self.k["driver"] * e; self.team[t] = self.team.get(t, -.6) + self.k["team"] * e
            dead = float(r["finish"][i] is None); self.out[t] = self.out.get(t, self.league) + .03 * (dead - self.out.get(t, self.league)); self.league += .002 * (dead - self.league)

    def race(self, cars: list[tuple[str, str]], n: int = 20000, seed: int = 1) -> tuple[dict, np.ndarray]:
        """Szanse na miejsca i macierz pojedynków [i, j]: i przed j, gdy choć jeden z nich dojechał."""
        rng = np.random.default_rng(seed); s, risk = self.of(cars); c = len(cars)
        dead = rng.random((n, c)) < risk; z = np.where(dead, -99 + rng.random((n, c)), s + rng.normal(0, self.k["noise"], (n, c)))
        rank = (-z).argsort(1).argsort(1); duel = np.full((c, c), np.nan)
        for i in range(c):
            for j in range(i + 1, c):
                k = ~(dead[:, i] & dead[:, j]); duel[i, j] = (rank[k, i] < rank[k, j]).mean(); duel[j, i] = 1 - duel[i, j]
        return {m: ((rank < x) & ~dead).mean(0) for m, x in PLACES.items()}, duel

    def quali(self, cars: list[tuple[str, str]], noise: float = QUALI) -> np.ndarray:
        """[i, j]: szansa, że kierowca i będzie w kwalifikacjach przed j. Bez awarii, więc wystarczy różnica sił."""
        s, _ = self.of(cars); return norm.cdf((s[:, None] - s[None]) / (noise * 2 ** .5))


def predict(done: list[dict], race: dict) -> list[dict]:
    m = Strength()
    for r in done: m.year(r["season"]); m.learn(r)
    m.year(race["season"]); cars = race["cars"]; places, duel = m.race(cars); q = m.quali(cars); key = {"season": race["season"], "race": race["race"], "model": VERSION}
    clip = lambda v: round(float(np.clip(v, .001, .999)), 4)
    return [key | {"market": k, "runner": cars[i][0], "p": clip(p[i])} for k, p in places.items() for i in range(len(cars))] \
        + [key | {"market": "duel", "runner": f"{cars[i][0]}>{cars[j][0]}", "p": clip(duel[i, j])} for i in range(len(cars)) for j in range(len(cars)) if i != j] \
        + [key | {"market": "quali_duel", "runner": f"{cars[i][0]}>{cars[j][0]}", "p": clip(q[i, j])} for i in range(len(cars)) for j in range(len(cars)) if i != j]


def exam(done: list[dict]) -> dict:
    m, rows = Strength(), []
    for r in done:
        m.year(r["season"])
        if r["season"] >= TESTED:
            places, duel = m.race(r["cars"], 8000); f = r["finish"]; part = "exam" if r["season"] >= EXAM else "tuning"
            rows += [(part, k, float(p[i]), f[i] is not None and f[i] <= PLACES[k]) for k, p in places.items() for i in range(len(f))]
            # Pojedynek: każda para raz; obaj poza metą = bez rozstrzygnięcia.
            rows += [(part, "duel", float(duel[i, j]), (f[i] or 99) < (f[j] or 99)) for i in range(len(f)) for j in range(i + 1, len(f)) if f[i] or f[j]] if len(f) else []
            q, w = r["quali"], m.quali(r["cars"]); rows += [(part, "quali_duel", float(w[i, j]), q[i] < q[j]) for i in range(len(q)) for j in range(i + 1, len(q)) if q[i] and q[j]]
        m.learn(r)
    out: dict = {"tuned_on": f"{TESTED}-{EXAM - 1}", "exam_since": EXAM, "last_race": f"{done[-1]['season']} {done[-1]['race']}"}
    for part in ("tuning", "exam"):
        out[part] = {}
        for k in (*PLACES, "duel", "quali_duel"):
            p = np.clip([x[2] for x in rows if x[:2] == (part, k)], 1e-3, .999); y = np.array([x[3] for x in rows if x[:2] == (part, k)]); base = y.mean(); ll = lambda q: round(float(-np.where(y, np.log(q), np.log(1 - q)).mean()), 4)
            if k.endswith("duel"): base = .5; p, y = np.maximum(p, 1 - p), y == (p >= .5)  # od strony faworyta
            out[part][k] = {"n": len(y), "logloss": ll(p), "no_knowledge": ll(np.full(len(y), base)), "calibration": [{"said": round(float(p[j].mean()), 3), "happened": round(float(y[j].mean()), 3), "n": int(j.sum())} for a, b in zip((0, .15, .3, .5, .7, .85), (.15, .3, .5, .7, .85, 1.01)) if (j := (p >= a) & (p < b)).any()]}
    return out


def main() -> None:
    now = datetime.now(timezone.utc)
    with tempfile.TemporaryDirectory() as tmp:
        git = lambda *a: subprocess.run(["git", *a], check=True, timeout=400, capture_output=True)
        git("clone", "-q", "--depth", "1", "--filter=blob:none", "--sparse", REPO, tmp); git("-C", tmp, "sparse-checkout", "set", *(f"src/data/seasons/{y}" for y in range(FIRST, now.year + 2)))
        done, soon = read(Path(tmp) / "src/data/seasons")
    if sys.argv[1:] == ["exam"]:
        r = exam(done); REPORT.write_text(json.dumps(r, indent=1) + "\n"); print(json.dumps(r)); return
    race = next((r for r in sorted(soon, key=lambda r: r["start"]) if now < r["start"] < now + HORIZON and len(r["cars"]) >= 18), None)
    if not race: print(f"f1 {VERSION}: brak wyścigu w najbliższych {HORIZON.days} dniach"); return
    import psycopg
    save = predict(done, race)
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c: n = c.execute(SAVE, (json.dumps(save, allow_nan=False),)).rowcount
    print(f"f1 {VERSION}: uczenie na {len(done)} wyścigach, najbliższy {race['season']} {race['race']}, zapisane {n}")


if __name__ == "__main__":
    main()
