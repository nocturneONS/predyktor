"""Klasyfikacje Formuły 1: kierowcy i konstruktorzy (właściciel, 29.12.2026, 19:05). Źródło: F1DB (CC BY 4.0), w 2026 po każdym wyścigu tego samego dnia albo następnego ranka.

Miejsca i punkty są gotowe w źródle (z karami i sprintami). Zwycięstwa i podia liczymy z wyścigów niedzielnych, sprinty się do nich nie liczą.
Przed pierwszym wyścigiem nowego sezonu zostaje końcowa klasyfikacja poprzedniego.
"""
from __future__ import annotations

import subprocess
import tempfile
from collections import Counter
from pathlib import Path

import yaml

REPO = "https://github.com/f1db/f1db"


def load(path: Path):
    return (yaml.load(path.read_text(encoding="utf-8"), Loader=yaml.BaseLoader) or []) if path.exists() else []


def f1(data: Path, today_year: int) -> dict:
    """data: folder src/data z repozytorium F1DB."""
    season = next(s for y in (today_year, today_year - 1) if load((s := data / "seasons" / str(y)) / "driver-standings.yml"))
    races = [r for r in sorted((season / "races").iterdir()) if load(r / "race-results.yml") and load(r / "driver-standings.yml")]; last = load(races[-1] / "race.yml")
    team, wins, podiums = {}, Counter(), Counter()
    for r in races:
        for x in load(r / "race-results.yml"):
            team[x["driverId"]] = x["constructorId"]
            if x["position"] in ("1", "2", "3"):
                for who in (x["driverId"], "c:" + x["constructorId"]): podiums[who] += 1; wins[who] += x["position"] == "1"
    country = lambda c: load(data / "countries" / f"{c}.yml")["alpha2Code"].lower()
    number = lambda v: int(v) if float(v).is_integer() else float(v)

    def rows(kind: str) -> list[dict]:
        file, field = f"{kind}-standings.yml", f"{kind}Id"; now = load(season / file); out = []
        # Klasyfikacja sezonu i po ostatnim wyścigu mogą się różnić tylko o późniejsze kary, więc bierzemy tę z sezonu.
        before = {x[field]: int(x["position"]) for x in load(races[-2] / file) if x["position"].isdigit()} if len(races) > 1 else {}
        for i, x in enumerate(now, 1):
            who, k = x[field], x[field] if kind == "driver" else "c:" + x[field]; d = load(data / f"{kind}s" / f"{who}.yml")
            row = dict(pos=int(x["position"]) if x["position"].isdigit() else i, team=d["name"], cc=country(d["nationalityCountryId"] if kind == "driver" else d["countryId"]), w=wins[k], pod=podiums[k], pts=number(x["points"]), prev=before.get(who))
            if kind == "driver" and who in team: row["car"] = load(data / "constructors" / f"{team[who]}.yml")["name"]
            out.append(row)
        return out

    tables = [dict(title="Kierowcy", rows=rows("driver")), dict(title="Konstruktorzy", rows=rows("constructor"))]
    if len(tables[0]["rows"]) < 18 or len(tables[1]["rows"]) < 9: raise ValueError("niepełna klasyfikacja")
    return dict(id="f1", sport="f1", kind="f1", name="Formuła 1", season=season.name, as_of=last["date"], source="F1DB (CC BY 4.0)", source_url=REPO, tables=tables)


def download(today_year: int) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        run = lambda *a: subprocess.run(["git", *a], check=True, timeout=240, capture_output=True)
        run("clone", "-q", "--depth", "1", "--filter=blob:none", "--sparse", REPO, tmp)
        run("-C", tmp, "sparse-checkout", "set", *(f"src/data/{x}" for x in (f"seasons/{today_year}", f"seasons/{today_year - 1}", "drivers", "constructors", "countries")))
        return f1(Path(tmp) / "src/data", today_year)
