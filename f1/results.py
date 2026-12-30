"""Kalendarz i wyniki Formuły 1 do łączenia kursów z wyścigiem i rozliczania typów (właściciel, 29.12.2026, 20:15). Źródło: F1DB (CC BY 4.0), to samo co w Rankingach.

Jolpica i OpenF1 odpadły: ich darmowe dane są tylko do użytku niekomercyjnego.
Wyścig: miejsce każdego kierowcy (0 = nie ukończył lub zdyskwalifikowany; kto nie wystartował, tego nie ma), zwycięski zespół, pole position i najszybsze okrążenie.
Sezon: klasyfikacja kierowców i konstruktorów, dopiero gdy wszystkie wyścigi z kalendarza mają wynik. Późniejsza kara zmienia wynik, a baza poprawia rozliczenie.
"""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from standings.f1 import REPO, load

SAVE = """INSERT INTO public.f1_races AS r (season, race, round, start_at, result) VALUES (%(season)s, %(race)s, %(round)s, %(start)s, %(result)s::jsonb)
ON CONFLICT (season, race) DO UPDATE SET round = excluded.round, start_at = excluded.start_at, result = COALESCE(excluded.result, r.result), updated_at = now()
WHERE (r.round, r.start_at) IS DISTINCT FROM (excluded.round, excluded.start_at) OR r.result IS DISTINCT FROM COALESCE(excluded.result, r.result)"""
# Typ na wyścig: godzina startu z kalendarza, potem wynik (typy rozlicza wyzwalacz w bazie).
MOVE = """UPDATE public.sport_matches s SET start_at = r.start_at, updated_at = now() FROM public.f1_races r
WHERE s.sport = 'f1' AND s.result IS NULL AND s.start_at > now() AND r.start_at > now() AND s.match_key = r.season || '|' || r.race AND s.start_at > r.start_at"""
SETTLE = """UPDATE public.sport_matches s SET result = x.res, result_at = now(), updated_at = now()
FROM (SELECT season || '|' || race AS key, jsonb_build_object('status', 'final', 'source', 'f1db') || result AS res FROM public.f1_races WHERE result IS NOT NULL) x
WHERE s.sport = 'f1' AND s.match_key = x.key AND s.result IS DISTINCT FROM x.res"""
MISSING = "SELECT season || ' ' || race FROM public.f1_races WHERE result IS NULL AND start_at BETWEEN now() - interval '20 days' AND now() - interval '2 days' AND race <> 'championship' ORDER BY start_at"


def start(r: dict) -> datetime:
    return datetime.fromisoformat(f"{r['date']}T{r.get('time') or '13:00'}").replace(tzinfo=timezone.utc)


def race_result(folder: Path) -> dict | None:
    rows = load(folder / "race-results.yml")
    if not rows: return None
    # DNS i DNP: nie wystartował, więc zakład na niego zwykle jest zwracany. Decyduje admin.
    order = {x["driverId"]: int(x["position"]) if x["position"].isdigit() else 0 for x in rows if x["position"] not in ("DNS", "DNP", "DNQ", "DNPQ", "WD", "EX")}
    first = lambda name: next((x["driverId"] for x in load(folder / name) if x["position"] == "1"), None)
    quali = {x["driverId"]: int(x["position"]) for x in load(folder / "qualifying-results.yml") if x["position"].isdigit()}
    out = {"order": order, "quali": quali, "car": next((x["constructorId"] for x in rows if x["position"] == "1"), None), "pole": first("qualifying-results.yml"), "fastest_lap": first("fastest-laps.yml")}
    return {k: v for k, v in out.items() if v}


def season_rows(season: Path) -> list[dict]:
    y, out = int(season.name), []
    for d in sorted((season / "races").iterdir()):
        r = load(d / "race.yml")
        if r: out.append({"season": y, "race": r["grandPrixId"], "round": int(r["round"]), "start": start(r), "result": race_result(d)})
    if not out: return []
    done = all(r["result"] for r in out); table = {x[k]: int(x["position"]) for f, k in (("driver", "driverId"), ("constructor", "constructorId")) for x in load(season / f"{f}-standings.yml") if x["position"].isdigit()}
    out.append({"season": y, "race": "championship", "round": 0, "start": max(r["start"] for r in out), "result": {"order": table} if done and table else None})
    # Dwa wyścigi w tym samym kraju mają w F1DB osobne numery, więc klucz jest niepowtarzalny. Gdyby kiedyś nie był, zatrzymujemy się.
    if len({r["race"] for r in out}) != len(out): raise ValueError(f"{y}: powtórzony wyścig")
    return out


def main():
    import psycopg
    now = datetime.now(timezone.utc)
    with tempfile.TemporaryDirectory() as tmp:
        run = lambda *a: subprocess.run(["git", *a], check=True, timeout=240, capture_output=True)
        run("clone", "-q", "--depth", "1", "--filter=blob:none", "--sparse", REPO, tmp)
        years = (now.year, now.year + 1) if now.month > 9 else (now.year,) if now.month > 2 else (now.year - 1, now.year)
        run("-C", tmp, "sparse-checkout", "set", *(f"src/data/seasons/{y}" for y in years))
        rows = [r for y in years if (s := Path(tmp) / "src/data/seasons" / str(y)).joinpath("races").exists() for r in season_rows(s)]
    if not rows: raise SystemExit("F1DB: brak kalendarza")
    with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c, c.cursor() as cur:
        cur.executemany(SAVE, [r | {"result": json.dumps(r["result"]) if r["result"] else None} for r in rows])
        cur.execute(MOVE)
        settled = cur.execute(SETTLE).rowcount
        missing = [x[0] for x in cur.execute(MISSING).fetchall()]
    print(f"Formuła 1: wyścigi {sum(r['round'] > 0 for r in rows)}, z wynikiem {sum(bool(r['result']) for r in rows if r['round'])}, wydarzenia z typami rozliczone {settled}")
    if missing: print(f"::warning::Formuła 1: bez wyniku {missing}")


if __name__ == "__main__":
    main()
