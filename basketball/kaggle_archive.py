"""Archiwum NBA z dwóch publicznych zbiorów Kaggle (CC0): kursy 2007–2026 i statystyki mecz po meczu od sezonu 2014/15.

Użycie: python -m basketball.kaggle_archive <folder z rozpakowanymi zbiorami> <folder wyjściowy>
Zapisuje tylko potrzebne sezony i kolumny; okres przygotowawczy pominięty.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

FIRST_SEASON = 2015  # rok zakończenia: 2015 = 2014/15
TEAM = ["gameId", "gameDate", "gameType", "gameLabel", "teamId", "opponentTeamId", "home", "win", "teamScore", "opponentScore", "assists", "blocks", "steals",
        "fieldGoalsAttempted", "fieldGoalsMade", "threePointersAttempted", "threePointersMade", "freeThrowsAttempted", "freeThrowsMade",
        "reboundsDefensive", "reboundsOffensive", "foulsPersonal", "turnovers", "numMinutes", "q1Points", "q2Points", "q3Points", "q4Points", "otAllPoints"]
PLAYER = ["gameId", "gameDate", "gameType", "personId", "firstName", "lastName", "playerteamId", "opponentteamId", "home", "startingPosition", "comment", "numMinutes", "points",
          "assists", "blocks", "steals", "fieldGoalsAttempted", "fieldGoalsMade", "threePointersAttempted", "threePointersMade", "freeThrowsAttempted", "freeThrowsMade",
          "reboundsDefensive", "reboundsOffensive", "foulsPersonal", "turnovers", "plusMinusPoints"]


def season(dates: pd.Series) -> pd.Series:
    """Rok zakończenia sezonu; granica 1 września, a sezon 2019/20 kończył się w październiku 2020."""
    late = (dates >= "2020-07-01") & (dates < "2020-11-01")
    return (dates.dt.year + (dates.dt.month >= 9)).where(~late, 2020)


def keep(d: pd.DataFrame) -> pd.DataFrame:
    d = d.assign(gameDate=pd.to_datetime(d["gameDate"], errors="coerce")).dropna(subset=["gameDate"])
    d = d[~d["gameType"].astype(str).str.contains("pre|all-star|all star", case=False)]
    d = d.assign(season=season(d["gameDate"]))
    return d[d["season"] >= FIRST_SEASON]


def write(d: pd.DataFrame, out: Path, name: str, monthly: bool = False) -> None:
    """monthly: bieżący sezon w plikach miesięcznych, żeby codzienna aktualizacja zmieniała tylko jeden mały plik."""
    if monthly:
        d = d.assign(part=d["gameDate"].dt.strftime("-%Y%m"))
    for (s, part), g in d.assign(part=d["part"] if monthly else "").groupby(["season", "part"]):
        if monthly:
            (out / f"{int(s) - 1}-{int(s) % 100:02d}-{name}.csv.gz").unlink(missing_ok=True)
        g = g.sort_values(["gameDate", "gameId"], kind="stable").drop(columns=["season", "part"])
        g = g.assign(gameDate=g["gameDate"].dt.strftime("%Y-%m-%d %H:%M"))
        path = out / f"{int(s) - 1}-{int(s) % 100:02d}{part}-{name}.csv.gz"
        g.to_csv(path, index=False, compression={"method": "gzip", "mtime": 0})
        print(path.name, len(g), "mecze", g["gameId"].nunique(), g["gameType"].value_counts().to_dict(), path.stat().st_size)


def current(source: Path, out: Path) -> None:
    """Tylko trwający sezon (codzienne uzupełnianie)."""
    team = keep(pd.read_csv(source / "TeamStatistics.csv", usecols=TEAM, low_memory=False))
    now = team["season"].max()
    write(team[team["season"] == now], out, "team-games", True)
    parts = [keep(c) for c in pd.read_csv(source / "PlayerStatistics.csv", usecols=PLAYER, low_memory=False, chunksize=200_000)]
    players = pd.concat(parts)
    write(players[players["season"] == now], out, "player-games", True)


def main(source: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    odds = pd.read_csv(source / "nba_2008-2026.csv")
    odds.to_csv(out / "odds-2007-2026.csv.gz", index=False, compression={"method": "gzip", "mtime": 0})
    print(odds.groupby("season")[["spread", "total", "moneyline_home"]].agg(lambda x: round(x.notna().mean(), 3)).assign(n=odds.groupby("season").size()).to_string())
    pd.read_csv(source / "TeamHistories.csv").query("league == 'NBA'").to_csv(out / "team-names.csv", index=False)
    write(keep(pd.read_csv(source / "TeamStatistics.csv", usecols=TEAM, low_memory=False)), out, "team-games")
    parts = [keep(c) for c in pd.read_csv(source / "PlayerStatistics.csv", usecols=PLAYER, low_memory=False, chunksize=200_000)]
    write(pd.concat(parts), out, "player-games")


if __name__ == "__main__":
    (current if sys.argv[3:] == ["current"] else main)(Path(sys.argv[1]), Path(sys.argv[2]))
