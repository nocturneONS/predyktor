"""Statystyki drużyn do szczegółów typu: piłka i hokej (właściciel, 27.12.2026), NFL, Euroliga i Formuła 1 (30.12.2026, 9:44). Zapis: public.team_form; typ zamraża je przy publikacji.

Uruchom: python -m standings.team_form (po standings.build, workflow standings.yml). Tylko źródła, które wolno pokazywać:
- piłka: archiwum/Football (football-data.co.uk), bieżący sezon; bezpośrednie mecze od 2015 r.;
- hokej: archiwum/NHL/mecze (MoneyPuck, za zgodą), zwycięzcy karnych z minmaxxxer (CC BY 4.0) i Kaggle (CC0).
- NFL: nflverse (CC BY 4.0), punkty i jardy sezonu, bezpośrednie mecze od 1999 r.;
- Euroliga: Wikipedia (CC BY-SA 4.0) i nasze archiwum od 2016/17. Same wyniki: zbiórek, rzutów i zawodników nie ma w żadnym źródle, którego wolno użyć komercyjnie;
- Formuła 1: F1DB (CC BY 4.0), kierowcy zamiast drużyn: [data, wyścig, miejsce w kwalifikacjach, miejsce na mecie (0 = nie ukończył)].
- MLS: football-data.co.uk (USA.csv), wyniki od 2012 r.
view: n meczów, s = średnia z sezonu, l5 = z 5 ostatnich, games = [data, rywal, u siebie, zdobyte, stracone] od najnowszego, h2h = {rywal: [wygrane, remisy, porażki, do 5 ostatnich]}.
Piłka: na końcu każdego meczu (games i h2h) żółte i czerwone kartki obu drużyn razem; bez danych w źródle ich nie ma.
"""
from __future__ import annotations

import csv
import gzip
import json
import os
import re
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

ARCH = Path(__file__).resolve().parents[1] / "archiwum"
LEAGUES = {"B1", "D1", "E0", "E1", "F1", "G1", "I1", "N1", "P1", "SC0", "SP1", "T1"}


def num(v):
    try: return float(v)
    except (TypeError, ValueError): return None


def mean(values, d=2):
    v = [x for x in values if x is not None]
    return round(sum(v) / len(v), d) if v else None


def view(games: list[dict], block, rivals: set[str], history: list[dict]) -> dict:
    """games: mecze sezonu od najstarszego; history: wszystkie mecze drużyny od najstarszego."""
    cards = lambda g: list(g.get("cards") or ())
    row = lambda g: [g["day"], g["opp"], int(g["home"]), g["f"], g["a"], *cards(g)]
    h2h: dict[str, list] = {}
    for g in history:
        if g["opp"] not in rivals: continue
        x = h2h.setdefault(g["opp"], [0, 0, 0, []]); x[0 if g["f"] > g["a"] else 1 if g["f"] == g["a"] else 2] += 1; x[3].append([g["day"], int(g["home"]), g["f"], g["a"], *cards(g)])
    return {"n": len(games), "s": block(games), "l5": block(games[-5:]), "games": [row(g) for g in reversed(games)], "h2h": {k: v[:3] + [v[3][::-1][:5]] for k, v in h2h.items()}}


# ---------- piłka ----------
def football_day(v: str) -> str | None:
    for f in ("%d/%m/%Y", "%d/%m/%y"):
        try: return datetime.strptime(v.strip(), f).date().isoformat()
        except ValueError: pass
    return None


def football_matches(root: Path) -> dict[tuple[str, str], list[dict]]:
    """(liga, drużyna) -> mecze; walkowery bez statystyk zostają tylko w bezpośrednich."""
    out: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for path in sorted(root.rglob("[0-9]*_[0-9]*.csv")):
        try: text = path.read_text(encoding="utf-8-sig")
        except UnicodeDecodeError: text = path.read_text(encoding="cp1252")
        for r in csv.DictReader(text.splitlines()):
            r = {str(k).strip(): v for k, v in r.items()}; div = (r.get("Div") or "").strip(); day = football_day(r.get("Date") or ""); hg, ag = num(r.get("FTHG")), num(r.get("FTAG"))
            if div not in LEAGUES or not day or hg is None or ag is None: continue
            h, a = r["HomeTeam"].strip(), r["AwayTeam"].strip(); shown = [num(r.get(c)) for c in ("HY", "AY", "HR", "AR")]
            cards = None if None in shown else (int(shown[0] + shown[1]), int(shown[2] + shown[3]))
            for me, opp, home, f, g, x, y in ((h, a, True, hg, ag, "H", "A"), (a, h, False, ag, hg, "A", "H")):
                out[div, me].append(dict(day=day, season=path.stem, opp=opp, home=home, f=int(f), a=int(g), xg=num(r.get(x + "xG")), xga=num(r.get(y + "xG")), sot=num(r.get(x + "ST")), cards=cards))
    for v in out.values(): v.sort(key=lambda g: g["day"])
    return out


def mls_matches(path: Path) -> dict[tuple[str, str], list[dict]]:
    """MLS: same wyniki, razem z play-off (forma liczy każdy mecz). Bez strzałów, xG i kartek, bo źródło ich nie ma."""
    out: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for r in csv.DictReader(path.read_text(encoding="utf-8-sig").splitlines()):
        day, hg, ag = football_day(r.get("Date") or ""), num(r.get("HG")), num(r.get("AG"))
        if not day or hg is None or ag is None: continue
        h, a = r["Home"].strip(), r["Away"].strip()
        for me, opp, home, f, g in ((h, a, True, hg, ag), (a, h, False, ag, hg)): out["MLS", me].append(dict(day=day, season=r["Season"].strip(), opp=opp, home=home, f=int(f), a=int(g)))
    for v in out.values(): v.sort(key=lambda g: g["day"])
    return out


def mls_block(games: list[dict]) -> dict:
    share = lambda hit: round(100 * sum(map(hit, games)) / len(games)) if games else None
    return {"gf": mean([g["f"] for g in games]), "ga": mean([g["a"] for g in games]), "won": share(lambda g: g["f"] > g["a"]), "draws": share(lambda g: g["f"] == g["a"])}


def mls(path: Path = ARCH / "Football" / "USA" / "USA.csv") -> list[dict]:
    """Do 5 meczów nowego sezonu średnie liczymy razem z poprzednim: krótki sezon 2027 ma tylko 14 kolejek."""
    every = mls_matches(path); order = sorted({(g["season"], g["day"]) for v in every.values() for g in v}, key=lambda x: x[1]); season = order[-1][0]; past = next(s for s, _ in reversed(order) if s != season)
    teams = {t for (_, t), v in every.items() if v[-1]["season"] in (season, past)}; out = []
    for t in sorted(teams):
        v = every["MLS", t]; now = [g for g in v if g["season"] == season]; now = now if len(now) >= 5 else [g for g in v if g["season"] in (season, past)]
        out.append(dict(sport="football", key=t, name=t, last=v[-1]["day"], stats=view(now, mls_block, teams, v) | {"league": "MLS"}))
    return out


def football_block(games: list[dict]) -> dict:
    shot = [g for g in games if g["sot"] is not None]; sot = sum(g["sot"] for g in shot)
    return {"xg": mean([g["xg"] for g in games]), "xga": mean([g["xga"] for g in games]), "sot": mean([g["sot"] for g in shot], 1), "conv": round(100 * sum(g["f"] for g in shot) / sot, 1) if sot else None}


def football(root: Path = ARCH / "Football") -> list[dict]:
    every = football_matches(root); season = max(g["season"] for v in every.values() for g in v); now = {k: [g for g in v if g["season"] == season] for k, v in every.items()}
    teams = {k for k, v in now.items() if v}; rivals = defaultdict(set)
    for div, t in teams: rivals[div].add(t)
    # Drużyna mogła grać niżej lub wyżej: bezpośrednie mecze zbieramy ze wszystkich naszych lig.
    past = defaultdict(list)
    for (_, t), v in every.items(): past[t] += v
    return [dict(sport="football", key=t, name=t, last=now[div, t][-1]["day"], stats=view(now[div, t], football_block, rivals[div], sorted(past[t], key=lambda g: g["day"])) | {"league": div}) for div, t in sorted(teams)]


# ---------- hokej ----------
def gz(path: Path) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf-8") as f: return list(csv.DictReader(f))


# Do 2021/22 MoneyPuck pisał te skróty z kropką.
OLD = {"L.A": "LAK", "N.J": "NJD", "S.J": "SJS", "T.B": "TBL"}


def nhl_shootouts(root: Path, code: dict[str, str]) -> dict[tuple[str, frozenset], str]:
    won = {}
    for r in gz(root / "winners-2013-2025.csv.gz"):
        if r["w"]: won[r["day"].replace("-", ""), frozenset((r["home"], r["away"]))] = r["home"] if float(r["w"]) else r["away"]
    for p in sorted(root.glob("nhl_*_odds.csv.gz")):
        for r in gz(p):
            h, a, x, y = code.get(r["home_team"]), code.get(r["away_team"]), num(r["home_score"]), num(r["away_score"])
            if h and a and x is not None and y is not None and x != y: won[r["date_et"].replace("-", ""), frozenset((h, a))] = h if x > y else a
    return won


def nhl_block(games: list[dict]) -> dict:
    rate = lambda goals, ice: round(3600 * sum(g[goals] for g in games) / t, 1) if (t := sum(g[ice] for g in games)) > 0 else None
    return {"gf": mean([g["f"] for g in games]), "ga": mean([g["a"] for g in games]), "sog": mean([g["sog"] for g in games], 1), "pp": rate("ppg", "ppt"), "pk": rate("pkg", "pkt")}


def nhl(root: Path = ARCH / "NHL" / "mecze") -> list[dict]:
    from standings.build import NHL
    names = NHL["E"] | NHL["W"]; code = {v: k for k, v in names.items()} | {"Montréal Canadiens": "MTL", "St.Louis Blues": "STL", "Utah Hockey Club": "UTA"}
    won = nhl_shootouts(root, code); files = sorted(root.glob("*-team-games.csv.gz")); every: dict[str, list[dict]] = defaultdict(list); lost = 0
    for path in files:
        special: dict[tuple, dict] = defaultdict(dict); rows = [r | {k: OLD.get(r[k], r[k]) for k in ("team", "opposingTeam")} for r in gz(path)]
        for r in rows: special[r["team"], r["gameId"]][r["situation"]] = r
        for (team, _), s in special.items():
            r = s.get("all")
            if not r: continue
            f, a = int(float(r["goalsFor"])), int(float(r["goalsAgainst"]))
            if f == a:  # karne: gol dla zwycięzcy; bez pewnego zwycięzcy mecz pomijamy
                w = won.get((r["gameDate"], frozenset((team, r["opposingTeam"]))))
                if not w: lost += 1; continue
                f, a = f + (w == team), a + (w != team)
            g = lambda k, c: float((s.get(k) or {}).get(c) or 0); d = r["gameDate"]
            every[team].append(dict(day=f"{d[:4]}-{d[4:6]}-{d[6:]}", season=path.name[:7], opp=r["opposingTeam"], home=r["home_or_away"] == "HOME", f=f, a=a, sog=float(r["shotsOnGoalFor"]),
                                    ppg=g("5on4", "goalsFor"), ppt=g("5on4", "iceTime"), pkg=g("4on5", "goalsAgainst"), pkt=g("4on5", "iceTime")))
    print(f"nhl: pominięte zapisy meczów bez zwycięzcy karnych: {lost}")
    out = []
    for t in names:
        v = sorted(every[t], key=lambda g: g["day"]); now = [g for g in v if g["season"] == files[-1].name[:7]]
        if now: out.append(dict(sport="nhl", key=t, name=names[t], last=now[-1]["day"], stats=view(now, nhl_block, set(names) - {t}, v)))
    return out


# ---------- NFL ----------
def nfl_matches(games: str, week: str) -> tuple[dict[str, list[dict]], int]:
    """games: terminarz z wynikami; week: statystyki drużyn trwającego sezonu."""
    from standings.nfl import CONF, MOVED
    yards = {}
    for r in csv.DictReader(week.splitlines()):
        v = lambda c: num(r.get(c)) or 0.0
        yards[r["game_id"], MOVED.get(r["team"], r["team"])] = (v("passing_yards") + v("rushing_yards") - abs(v("sack_yards_lost")), v("passing_interceptions") + v("fumbles_lost_total"))
    out: dict[str, list[dict]] = defaultdict(list)
    for r in csv.DictReader(games.splitlines()):
        x, y = num(r["home_score"]), num(r["away_score"])
        if r["result"].strip() in ("", "NA") or x is None or y is None: continue
        h, a = (MOVED.get(r[k], r[k]) for k in ("home_team", "away_team"))
        if h not in CONF or a not in CONF: continue
        for me, opp, home, f, g in ((h, a, True, x, y), (a, h, False, y, x)):
            own, other = yards.get((r["game_id"], me)), yards.get((r["game_id"], opp)); out[me].append(dict(day=r["gameday"], season=int(r["season"]), opp=opp, home=home, f=int(f), a=int(g), yds=own and own[0], ydsa=other and other[0], tov=own and own[1]))
    for v in out.values(): v.sort(key=lambda g: g["day"])
    return out, max(g["season"] for v in out.values() for g in v)


def nfl(games: str | None = None, week: str | None = None) -> list[dict]:
    from standings.nfl import NAMES, download
    if games is None:
        import requests
        games = download(); y = max(int(r["season"]) for r in csv.DictReader(games.splitlines()) if r["result"].strip() not in ("", "NA"))
        r = requests.get(f"https://github.com/nflverse/nflverse-data/releases/download/stats_team/stats_team_week_{y}.csv", timeout=60); r.raise_for_status(); week = r.text
    every, season = nfl_matches(games, week or "game_id,team\n")
    block = lambda g: {"npf": mean([x["f"] for x in g], 1), "npa": mean([x["a"] for x in g], 1), "nyds": mean([x["yds"] for x in g], 1), "nydsa": mean([x["ydsa"] for x in g], 1), "ntov": mean([x["tov"] for x in g], 1)}
    return [dict(sport="nfl", key=t, name=NAMES[t], last=now[-1]["day"], stats=view(now, block, set(NAMES) - {t}, every[t])) for t in NAMES if (now := [g for g in every[t] if g["season"] == season])]


# ---------- Euroliga ----------
def euroleague(now: list[tuple] | None = None, archive: Path = ARCH / "Euroliga" / "games.csv") -> list[dict]:
    """now: mecze trwającego sezonu (dzień, gospodarz, gość, punkty, punkty, dogrywka)."""
    from standings.euroleague import NAME
    if now is None:
        from euroleague.model import current
        now, _ = current()
    past = [(r["day"], r["home"], r["away"], int(r["hs"]), int(r["as"])) for r in csv.DictReader(archive.read_text(encoding="utf-8").splitlines())]
    fresh = sorted({(str(d), h, a, int(x), int(y)) for d, h, a, x, y, *_ in now}); every, season = defaultdict(list), defaultdict(list)
    for rows, into in ((sorted(set(past) | set(fresh)), every), (fresh, season)):
        for d, h, a, x, y in rows:
            for me, opp, home, f, g in ((h, a, True, x, y), (a, h, False, y, x)): into[me].append(dict(day=d, opp=opp, home=home, f=f, a=g))
    block = lambda g: {"epf": mean([x["f"] for x in g], 1), "epa": mean([x["a"] for x in g], 1), "won": round(100 * sum(x["f"] > x["a"] for x in g) / len(g)) if g else None, "etp": mean([x["f"] + x["a"] for x in g], 1)}
    return [dict(sport="euroleague", key=t, name=NAME[t], last=season[t][-1]["day"], stats=view(season[t], block, set(NAME) - {t}, every[t])) for t in NAME if season[t]]


# ---------- Formuła 1 ----------
def f1(data: Path | None = None) -> list[dict]:
    """Kierowcy ostatniego sezonu z wynikami i wyścigi z dwóch sezonów. data: src/data z repozytorium F1DB."""
    import subprocess
    import tempfile

    from standings.f1 import REPO, load
    if data is None:
        with tempfile.TemporaryDirectory() as tmp:
            y = date.today().year; git = lambda *a: subprocess.run(["git", *a], check=True, timeout=240, capture_output=True)
            git("clone", "-q", "--depth", "1", "--filter=blob:none", "--sparse", REPO, tmp); git("-C", tmp, "sparse-checkout", "set", *(f"src/data/{x}" for x in (f"seasons/{y}", f"seasons/{y - 1}", f"seasons/{y - 2}", "drivers", "constructors")))
            return f1(Path(tmp) / "src/data")
    seen: dict[str, list[dict]] = defaultdict(list); place = lambda v: int(v) if str(v).isdigit() else 0
    for s in sorted(p for p in (data / "seasons").iterdir() if p.name.isdigit()):
        for d in sorted((s / "races").iterdir()) if (s / "races").exists() else []:
            rows, meta = load(d / "race-results.yml"), load(d / "race.yml")
            if not rows: continue
            quali = {x["driverId"]: place(x["position"]) for x in load(d / "qualifying-results.yml")}
            for x in rows:
                if x["position"] in ("DNS", "DNQ", "DNPQ", "DNP", "WD", "EX"): continue
                seen[x["driverId"]].append(dict(season=int(s.name), day=meta["date"], race=meta["grandPrixId"], quali=quali.get(x["driverId"]) or None, pos=place(x["position"]), pts=num(x.get("points")) or 0.0, team=x["constructorId"]))
    last = max(g["season"] for v in seen.values() for g in v); share = lambda g, f: round(100 * sum(map(f, g)) / len(g)) if g else None
    block = lambda g: {"fin": mean([x["pos"] for x in g if x["pos"]], 1), "quali": mean([x["quali"] for x in g], 1), "fpts": mean([x["pts"] for x in g], 1), "fpod": share(g, lambda x: 0 < x["pos"] <= 3), "ftop10": share(g, lambda x: 0 < x["pos"] <= 10), "dnf": share(g, lambda x: x["pos"] == 0)}
    out = []
    for who, v in seen.items():
        v.sort(key=lambda g: g["day"]); now = [g for g in v if g["season"] == last]; games = [g for g in v if g["season"] >= last - 1]
        if now: out.append(dict(sport="f1", key=who, name=load(data / "drivers" / f"{who}.yml")["name"], last=now[-1]["day"], stats={"n": len(now), "s": block(now), "l5": block(now[-5:]), "team": load(data / "constructors" / f"{now[-1]['team']}.yml")["name"], "games": [[g["day"], g["race"], g["quali"], g["pos"]] for g in reversed(games)]}))
    return out


def main() -> None:
    rows, failed = football() + mls() + nhl(), []
    # Źródła z sieci: błąd jednego nie zabiera pozostałych, na stronie zostają wtedy liczby sprzed najwyżej 4 dni.
    for name, run in (("nfl", nfl), ("euroleague", euroleague), ("f1", f1)):
        try: rows += run()
        except Exception as e: failed.append(name); print(f"::warning::{name}: statystyki pominięte ({type(e).__name__}: {str(e)[:160]})")
    save(rows)
    if len(failed) == 3: raise SystemExit("żadne źródło z sieci nie odpowiedziało")


def save(rows: list[dict]) -> None:
    print({s: sum(r["sport"] == s for r in rows) for s in ("football", "nhl", "nfl", "euroleague", "f1")}, "ostatni mecz", max(r["last"] for r in rows), f"{len(json.dumps(rows)) / 1e6:.2f} MB")
    if not os.environ.get("NEON_DATABASE_URL"): return
    import psycopg
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c, c.cursor() as cur:
        cur.execute("""INSERT INTO public.team_form AS f (sport, key, name, last_game, stats, updated_at)
            SELECT x.sport, x.key, x.name, x.last, x.stats, now() FROM jsonb_to_recordset(%s::jsonb) AS x(sport text, key text, name text, last date, stats jsonb)
            ON CONFLICT (sport, key) DO UPDATE SET name = excluded.name, last_game = excluded.last_game, stats = excluded.stats, updated_at = now()""", (json.dumps(rows),))
        print("zapisane", cur.rowcount)


if __name__ == "__main__":
    main()
