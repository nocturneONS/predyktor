"""Archiwum NHL: mecze i bramkarze z MoneyPuck.com (za zgodą MoneyPuck udzieloną właścicielowi), kursy z Kaggle (CC0) i Hugging Face (CC BY 4.0, minmaxxxer).

python -m hockey.archive <folder z pobranymi plikami> <folder wyjściowy>
"""
from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

FIRST = 2013  # sezon 2013/14; MoneyPuck oznacza sezon rokiem rozpoczęcia
KEYS = ["team", "season", "gameId", "opposingTeam", "home_or_away", "gameDate", "situation", "iceTime", "playoffGame"]
STATS = ["xGoals", "flurryScoreVenueAdjustedxGoals", "scoreVenueAdjustedxGoals", "shotsOnGoal", "shotAttempts", "goals", "highDangerxGoals", "highDangerGoals", "penalties", "penalityMinutes", "faceOffsWon"]
GOALIE = ["playerId", "season", "name", "gameId", "playerTeam", "opposingTeam", "home_or_away", "gameDate", "situation", "icetime", "xGoals", "goals", "flurryAdjustedxGoals", "ongoal", "xOnGoal", "highDangerxGoals", "highDangerGoals"]
GZ = {"method": "gzip", "mtime": 0}


def write(d: pd.DataFrame, out: Path, name: str) -> None:
    for s, g in d.groupby("season"):
        path = out / f"{int(s)}-{(int(s) + 1) % 100:02d}-{name}.csv.gz"
        g.sort_values(["gameDate", "gameId"], kind="stable").to_csv(path, index=False, compression=GZ)
        print(path.name, len(g), "mecze", g["gameId"].nunique(), g["gameDate"].min(), g["gameDate"].max(), path.stat().st_size)


def main(src: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    head = pd.read_csv(src / "all_teams.csv", nrows=1).columns
    cols = [c for c in KEYS + [s + side for s in STATS for side in ("For", "Against")] if c in head]
    print("brak kolumn", sorted(set(KEYS + [s + side for s in STATS for side in ("For", "Against")]) - set(cols)))
    t = pd.concat([c[(c["season"] >= FIRST) & c["situation"].isin(["all", "5on5", "5on4", "4on5"])] for c in pd.read_csv(src / "all_teams.csv", usecols=cols, chunksize=200_000)])
    write(t.drop_duplicates(["gameId", "team", "situation"]), out, "team-games")
    frames = []
    for f in sorted((src / "goalies").rglob("*.csv")):
        d = pd.read_csv(f, low_memory=False); d = d[(d["season"] >= FIRST) & (d["situation"] == "all")]
        frames.append(d[[c for c in GOALIE if c in d]])
    g = pd.concat(frames)
    write(g.drop_duplicates(["gameId", "playerId"]), out, "goalie-games")
    for name in ("nhl_2025_26_closing_odds", "nhl_2026_27_odds"):
        d = pd.read_csv(src / f"{name}.csv"); d.to_csv(out / f"{name}.csv.gz", index=False, compression=GZ); print(name, len(d), d["date_et"].min(), d["date_et"].max())
    for f in sorted((src / "kaggle").rglob("*.csv")):
        d = pd.read_csv(f, low_memory=False); print("==", f.name, d.shape, list(d.columns)[:150]); print(d.head(2).T.head(150).to_string()[:6000]); print(d.tail(1).T.head(12).to_string())
        d.to_csv(out / f"kaggle-{f.stem}.csv.gz", index=False, compression=GZ); print((out / f"kaggle-{f.stem}.csv.gz").stat().st_size)


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
