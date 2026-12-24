"""Forma zawodników i średnie drużyn NBA do propozycji typów (reguły Wojtka 3 i 4, 24.12.2026). Zapis: public.nba_form, tylko do użytku wewnętrznego.

Źródło: archiwum mecz po meczu bieżącego sezonu (Kaggle, CC0), odświeżane codziennie. Zawodnik: ostatnie 20 meczów, w których grał;
drużyna: średnia punktów zdobytych i straconych w całym sezonie.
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


def build(root: Path = ROOT) -> list[dict]:
    read = lambda n: pd.concat([pd.read_csv(f) for f in season_files(root, n)], ignore_index=True)
    team_of, rows = codes(root), []
    teams = read("team-games")
    for tid, g in teams.groupby("teamId"):
        if int(tid) in team_of:
            rows.append({"key": "team:" + team_of[int(tid)], "name": team_of[int(tid)], "team": team_of[int(tid)], "last": str(g["gameDate"].max())[:10],
                         "stats": {"games": len(g), "for": round(float(g["teamScore"].mean()), 2), "against": round(float(g["opponentScore"].mean()), 2)}})
    p = read("player-games")
    p = p[p["numMinutes"].fillna(0) > 0].sort_values(["gameDate", "gameId"])
    p["name"] = p["firstName"].fillna("").str.strip() + " " + p["lastName"].fillna("").str.strip()
    seen: dict[str, list] = {}
    for _, g in p.groupby("personId"):
        t = g.tail(LAST)
        ints = lambda c: [int(x) for x in t[c].fillna(0)]
        row = {"key": "player:" + player_key(t["name"].iloc[-1]), "name": t["name"].iloc[-1], "team": team_of.get(int(t["playerteamId"].iloc[-1])), "last": str(t["gameDate"].iloc[-1])[:10],
               "stats": {"games": len(g), "min": [round(float(x), 1) for x in t["numMinutes"]], "pts": ints("points")}}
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
