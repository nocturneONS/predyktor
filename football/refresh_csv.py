"""Odświeżenie plików bieżącego sezonu 12 lig z football-data.co.uk (to samo źródło co archiwum).

Plik jest podmieniany tylko wtedy, gdy zawiera wszystkie dotychczasowe mecze z tym samym wynikiem, więc zepsuta albo
ucięta odpowiedź niczego nie nadpisze.
"""
from __future__ import annotations

import csv
import io
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1] / "archiwum" / "Football"
FILES = {"B1": "BELGIUM", "D1": "GERMANY", "E0": "ENGLAND/premierleague", "E1": "ENGLAND/championship", "F1": "FRANCE", "G1": "GREECE",
         "I1": "ITALY", "N1": "DUTCH", "P1": "PORTUGAL", "SC0": "SCOTLAND", "SP1": "SPAIN", "T1": "TURKEY"}


def read(raw: bytes) -> list[dict]:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    return [r for r in csv.DictReader(io.StringIO(text)) if (r.get("Date") or "").strip() and (r.get("HomeTeam") or "").strip()]


def results(rows):
    return {(r["HomeTeam"].strip(), r["AwayTeam"].strip()): (r["FTHG"], r["FTAG"]) for r in rows if (r.get("FTHG") or "").strip()}


def check(league: str, old: bytes, new: bytes) -> str | None:
    """Powód odrzucenia nowego pliku albo None."""
    try:
        rows = read(new)
    except (csv.Error, UnicodeDecodeError):
        return "nieczytelny plik"
    if not rows or not {"Div", "FTHG", "FTAG", "HS", "AS", "HST", "AST"} <= set(rows[0]):
        return "brak wymaganych kolumn"
    if {r["Div"].strip() for r in rows} != {league}:
        return "inna liga"
    before, after = results(read(old)), results(rows)
    lost = [k for k, v in before.items() if after.get(k) != v]
    return f"{len(lost)} dotychczasowych meczów brakuje lub ma inny wynik, np. {lost[0]}" if lost else None


def main(season="2026_2027"):
    code, failed = season[2:4] + season[7:9], []
    for league, folder in FILES.items():
        path = ROOT / folder / f"{season}.csv"
        try:
            r = requests.get(f"https://www.football-data.co.uk/mmz4281/{code}/{league}.csv", timeout=30)
            r.raise_for_status()
            old = path.read_bytes()
            why = check(league, old, r.content)
        except (requests.RequestException, OSError) as e:
            why = str(e)[:200]
        if why:
            failed.append(league); print(f"::warning::{league}: bez zmian ({why})")
        else:
            a, b = read(old), read(r.content)
            print(f"{league}: {len(a)} -> {len(b)} meczów, ostatni {b[-1]['Date']}")
            path.write_bytes(r.content)
        time.sleep(1)
    if len(failed) == len(FILES):
        sys.exit("żaden plik nie został pobrany")


if __name__ == "__main__":
    main(*sys.argv[1:])
