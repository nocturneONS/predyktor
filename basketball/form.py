"""Forma zawodników i średnie drużyn NBA do propozycji typów (reguły Wojtka 3 i 4, 24.12.2026). Zapis: public.nba_form, tylko do użytku wewnętrznego.

Źródło: archiwum mecz po meczu bieżącego sezonu (Kaggle, CC0), odświeżane codziennie. Zawodnik: ostatnie 20 meczów, w których grał;
drużyna: średnia punktów zdobytych i straconych w całym sezonie.

Od 27.12.2026 pole "view" ma statystyki do szczegółów typu: średnia z sezonu (s), z ostatnich 5 meczów (l5) i mecze sezonu, najnowszy pierwszy.
Wskaźniki liczymy z sum, nie jako średnią procentów z meczów. Posiadania: rzuty z gry + 0,44 × wolne − zbiórki w ataku + straty, średnia obu drużyn.
"""
from __future__ import annotations

import json
import os
import re
import unicodedata
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent / "archiwum" / "NBA" / "kaggle"
LAST = 20
H2H_SINCE = "2025-01-01"  # bezpośrednie mecze w szczegółach typu (właściciel, 27.12.2026, 14:07)
CODES = {"ATL", "BOS", "BKN", "CHA", "CHI", "CLE", "DAL", "DEN", "DET", "GSW", "HOU", "IND", "LAC", "LAL", "MEM", "MIA", "MIL", "MIN", "NOP", "NYK", "OKC", "ORL", "PHI", "PHX", "POR", "SAC", "SAS", "TOR", "UTA", "WAS"}


def player_key(name: str) -> str:
    """Ten sam klucz co w liniach bukmacherów (workers/shared/players.ts): posortowane człony bez dopisków Jr., III."""
    n = str(name).lower().replace("ł", "l").replace("ı", "i")
    n = re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", n).encode("ascii", "ignore").decode())
    return " ".join(sorted(x for x in n.split() if x not in {"jr", "sr", "ii", "iii", "iv"}))


def season_files(root: Path, name: str) -> list[Path]:
    """Pliki miesięczne trwającego sezonu, np. 2026-27-202612-player-games.csv.gz."""
    files = sorted(root.glob(f"[0-9]*-[0-9][0-9]-[0-9]*-{name}.csv.gz"))
    return [f for f in files if f.name[:7] == files[-1].name[:7]] if files else []


def codes(root: Path) -> dict[int, str]:
    t = pd.read_csv(root / "team-names.csv")
    t = t[t["seasonActiveTill"] >= 2100]
    # W zbiorze są też drużyny pokazowe, a San Antonio ma skrót SAN.
    out = {int(i): {"SAN": "SAS"}.get(str(a).strip(), str(a).strip()) for i, a in zip(t["teamId"], t["teamAbbrev"])}
    out = {i: a for i, a in out.items() if a in CODES}
    if set(out.values()) != CODES or len(out) != 30:
        raise SystemExit(f"brakuje drużyn: {sorted(CODES - set(out.values()))}")
    return out


def div(a, b, k=1.0, d=1):
    return round(float(a) / float(b) * k, d) if b and float(b) > 0 else None


def possessions(t: pd.DataFrame, side: str = "") -> pd.Series:
    return t["fieldGoalsAttempted" + side] + 0.44 * t["freeThrowsAttempted" + side] - t["reboundsOffensive" + side] + t["turnovers" + side]


def team_view(g: pd.DataFrame, team_of: dict[int, str]) -> dict:
    """g: mecze drużyny od najstarszego, z kolumnami rywala (_o)."""
    def block(t):
        x = t.sum(numeric_only=True); n = len(t)
        reb, opp = x["reboundsOffensive"] + x["reboundsDefensive"], x["reboundsOffensive_o"] + x["reboundsDefensive_o"]
        miss = x["fieldGoalsAttempted"] - x["fieldGoalsMade"] + x["fieldGoalsAttempted_o"] - x["fieldGoalsMade_o"]
        return {"ortg": div(x["teamScore"], x["poss"], 100), "drtg": div(x["opponentScore"], x["poss"], 100), "efg": div(x["fieldGoalsMade"] + 0.5 * x["threePointersMade"], x["fieldGoalsAttempted"], 100),
                "reb": div(reb, reb + opp, 100), "miss": div(miss, n), "fg2a": div(x["fieldGoalsAttempted"] - x["threePointersAttempted"], n), "tov": div(x["turnovers"], n)}
    games = [[str(r.gameDate)[:10], team_of.get(int(r.opponentTeamId)), int(r.home), int(r.teamScore), int(r.opponentScore)] for r in g.iloc[::-1].itertuples()]
    return {"n": len(g), "s": block(g), "l5": block(g.tail(5)), "games": games}


def player_view(g: pd.DataFrame, team_of: dict[int, str]) -> dict:
    """g: mecze zawodnika od najstarszego, z sumami jego drużyny (_t) i rywala (_o). Wzory jak w Basketball Reference."""
    def block(t):
        x = t.sum(numeric_only=True); n = len(t); share = t["numMinutes"] / t["teamMin"]
        own = lambda c: (share * c).sum()
        return {"min": div(x["numMinutes"], n), "pts": div(x["points"], n), "fga": div(x["fieldGoalsAttempted"], n), "reb": div(x["reb"], n), "ast": div(x["assists"], n), "3pt": div(x["threePointersMade"], n), "3pa": div(x["threePointersAttempted"], n),
                "blk": div(x["blocks"], n), "stl": div(x["steals"], n), "ast36": div(x["assists"], x["numMinutes"], 36), "3pct": div(x["threePointersMade"], x["threePointersAttempted"], 100),
                "usg": div(x["fieldGoalsAttempted"] + 0.44 * x["freeThrowsAttempted"] + x["turnovers"], own(t["fieldGoalsAttempted_t"] + 0.44 * t["freeThrowsAttempted_t"] + t["turnovers_t"]), 100),
                "rebp": div(x["reb"], own(t["reboundsOffensive_t"] + t["reboundsDefensive_t"] + t["reboundsOffensive_o"] + t["reboundsDefensive_o"]), 100),
                "astp": div(x["assists"], own(t["fieldGoalsMade_t"]) - x["fieldGoalsMade"], 100), "stlp": div(x["steals"], own(possessions(t, "_o")), 100), "blkp": div(x["blocks"], own(t["fieldGoalsAttempted_o"] - t["threePointersAttempted_o"]), 100)}
    # Mecz: data, rywal, u siebie, minuty, punkty, zbiórki, asysty, trójki, bloki, przechwyty.
    games = [[str(r.gameDate)[:10], team_of.get(int(r.opponentteamId)), int(r.home), round(float(r.numMinutes)), int(r.points), int(r.reb), int(r.assists), int(r.threePointersMade), int(r.blocks), int(r.steals)] for r in g.iloc[::-1].itertuples()]
    return {"n": len(g), "s": block(g), "l5": block(g.tail(5)), "games": games}


def head_to_head(root: Path, season: pd.DataFrame, team_of: dict[int, str]) -> dict[str, dict[str, list]]:
    """drużyna -> rywal -> mecze od H2H_SINCE, najnowszy pierwszy: [data, u siebie, punkty, punkty rywala]. W starszych sezonach mecze pokazowe nie mają rodzaju i odpadają."""
    old = [pd.read_csv(f) for f in sorted(root.glob("[0-9][0-9][0-9][0-9]-[0-9][0-9]-team-games.csv.gz")) if int(f.name[:4]) + 1 >= int(H2H_SINCE[:4]) and f.name[:7] != season_files(root, "team-games")[-1].name[:7]]
    d = pd.concat([x[x["gameType"].notna()] for x in old] + [season], ignore_index=True).drop_duplicates(["gameId", "teamId"])
    d = d[d["gameDate"].astype(str) >= H2H_SINCE].sort_values(["gameDate", "gameId"], ascending=False)
    out: dict[str, dict[str, list]] = {}
    for r in d.itertuples():
        a, b = team_of.get(int(r.teamId)), team_of.get(int(r.opponentTeamId))
        if a and b: out.setdefault(a, {}).setdefault(b, []).append([str(r.gameDate)[:10], int(r.home), int(r.teamScore), int(r.opponentScore)])
    return out


def build(root: Path = ROOT) -> list[dict]:
    read = lambda n: pd.concat([pd.read_csv(f) for f in season_files(root, n)], ignore_index=True)
    team_of, rows = codes(root), []
    teams = read("team-games").drop_duplicates(["gameId", "teamId"])
    box = ["fieldGoalsAttempted", "fieldGoalsMade", "threePointersAttempted", "threePointersMade", "freeThrowsAttempted", "reboundsOffensive", "reboundsDefensive", "turnovers"]
    side = lambda s: teams[["gameId", "teamId"] + box].rename(columns={c: c + s for c in box} | {"teamId": "team" + s})
    full = teams.merge(side("_o"), left_on=["gameId", "opponentTeamId"], right_on=["gameId", "team_o"]).sort_values(["gameDate", "gameId"])
    full["poss"] = (possessions(full) + possessions(full, "_o")) / 2
    views = {int(t): team_view(g, team_of) for t, g in full.groupby("teamId") if int(t) in team_of}
    met = head_to_head(root, teams, team_of)
    for tid, g in teams.groupby("teamId"):
        if int(tid) in team_of:
            rows.append({"key": "team:" + team_of[int(tid)], "name": team_of[int(tid)], "team": team_of[int(tid)], "last": str(g["gameDate"].max())[:10],
                         "stats": {"games": len(g), "for": round(float(g["teamScore"].mean()), 2), "against": round(float(g["opponentScore"].mean()), 2), "view": (views.get(int(tid)) or {}) | {"h2h": met.get(team_of[int(tid)], {})}}})
    p = read("player-games")
    p = p[p["numMinutes"].fillna(0) > 0].sort_values(["gameDate", "gameId"])
    p["name"] = p["firstName"].fillna("").str.strip() + " " + p["lastName"].fillna("").str.strip()
    p["teamMin"] = p.groupby(["gameId", "playerteamId"])["numMinutes"].transform("sum") / 5
    q = p.drop_duplicates(["gameId", "personId"]).merge(side("_t"), left_on=["gameId", "playerteamId"], right_on=["gameId", "team_t"]).merge(side("_o"), left_on=["gameId", "opponentteamId"], right_on=["gameId", "team_o"]).sort_values(["gameDate", "gameId"])
    num = ["points", "assists", "blocks", "steals", "fieldGoalsAttempted", "fieldGoalsMade", "threePointersAttempted", "threePointersMade", "freeThrowsAttempted", "reboundsDefensive", "reboundsOffensive", "turnovers"]
    q[num] = q[num].fillna(0); q["reb"] = q["reboundsOffensive"] + q["reboundsDefensive"]
    pviews = {i: player_view(g, team_of) for i, g in q.groupby("personId")}
    seen: dict[str, list] = {}
    for pid, g in p.groupby("personId"):
        t = g.tail(LAST)
        ints = lambda c: [int(x) for x in t[c].fillna(0)]
        row = {"key": "player:" + player_key(t["name"].iloc[-1]), "name": t["name"].iloc[-1], "team": team_of.get(int(t["playerteamId"].iloc[-1])), "last": str(t["gameDate"].iloc[-1])[:10],
               "stats": {"games": len(g), "min": [round(float(x), 1) for x in t["numMinutes"]], "pts": ints("points"), "view": pviews.get(pid)}}
        seen.setdefault(row["key"], []).append(row)
    # Dwóch zawodników o tym samym kluczu: nie zgadujemy.
    return rows + [v[0] for v in seen.values() if len(v) == 1 and v[0]["team"]]


def main() -> None:
    rows = build()
    print(f"NBA: drużyny {sum(r['key'].startswith('team:') for r in rows)}, zawodnicy {sum(r['key'].startswith('player:') for r in rows)}, ostatni mecz {max(r['last'] for r in rows)}")
    if not os.environ.get("NEON_DATABASE_URL"):
        return
    import psycopg
    with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c, c.cursor() as cur:
        cur.execute("""INSERT INTO public.nba_form AS f (key, name, team, last_game, stats, updated_at)
            SELECT x.key, x.name, x.team, x.last, x.stats, now() FROM jsonb_to_recordset(%s::jsonb) AS x(key text, name text, team text, last date, stats jsonb)
            ON CONFLICT (key) DO UPDATE SET name = excluded.name, team = excluded.team, last_game = excluded.last_game, stats = excluded.stats, updated_at = now()""", (json.dumps(rows),))
        print("zapisane", cur.rowcount)


if __name__ == "__main__":
    main()
