"""Dopisywanie nowych meczów do plików z football-data.co.uk (to samo źródło co archiwum): bieżący sezon 12 lig, Ekstraklasa i MLS.

Strona daje tylko całe pliki, ale do archiwum trafia wyłącznie to, czego nie mamy (właściciel, 30.12.2026, 13:49): nowe mecze na koniec pliku i brakujące pola w starych (np. xG podane później).
Zapisanych wartości nie zmieniamy ani nie usuwamy, więc zepsuta albo ucięta odpowiedź niczego nie nadpisze. Inny wynik zapisanego meczu tylko zgłaszamy.
Pliku, który się na stronie nie zmienił, nie pobieramy: znacznik ETag albo Last-Modified pamięta archiwum/Football/refresh.json.
"""
from __future__ import annotations

import csv
import io
import json
import sys
import time
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1] / "archiwum" / "Football"
MARKS = ROOT / "refresh.json"
FILES = {"B1": "BELGIUM", "D1": "GERMANY", "E0": "ENGLAND/premierleague", "E1": "ENGLAND/championship", "F1": "FRANCE", "G1": "GREECE",
         "I1": "ITALY", "N1": "DUTCH", "P1": "PORTUGAL", "SC0": "SCOTLAND", "SP1": "SPAIN", "T1": "TURKEY"}
EXTRA = {"POL": "POLAND", "USA": "USA"}  # jeden plik ze wszystkimi sezonami, bez statystyk
NAMES = (("HomeTeam", "AwayTeam", "FTHG", "FTAG"), ("Home", "Away", "HG", "AG"))
SAME_DAYS = 4  # ta sama para i wynik w tak bliskich dniach to ten sam mecz z poprawioną datą


def decode(raw: bytes) -> tuple[str, str]:
    for enc in ("utf-8-sig" if raw.startswith(b"\xef\xbb\xbf") else "utf-8", "cp1252"):
        try: return raw.decode(enc), enc
        except UnicodeDecodeError: pass
    raise ValueError("nieczytelny plik")


def day(v: str) -> date:
    for f in ("%d/%m/%Y", "%d/%m/%y"):
        try: return datetime.strptime(v.strip(), f).date()
        except ValueError: pass
    raise ValueError(f"nieczytelna data {v[:20]!r}")


def table(text: str) -> tuple[list[str], list[list[str]]]:
    rows = list(csv.reader(io.StringIO(text))); return [c.strip() for c in rows[0]] if rows else [], rows[1:]


def merge(old: bytes, new: bytes, league: str) -> tuple[bytes, dict]:
    """(plik po dopisaniu, co się zmieniło). Wiersze bez zmian zostają co do bajtu takie same."""
    (a, enc), (b, _) = decode(old), decode(new); head, mine = table(a); cols, theirs = table(b)
    who = next((n for n in NAMES if set(n) <= set(head)), None)
    if not who or not {*who, "Date"} <= set(cols): raise ValueError("brak wymaganych kolumn")
    if "Div" in head and {r[cols.index("Div")].strip() for r in theirs if len(r) == len(cols) or any(r)} - {league, ""}: raise ValueError("inna liga")
    end = "\r\n" if "\r\n" in a else "\n"; lines = a.split(end)
    if len(lines) - lines.count("") != 1 + sum(any(r) for r in mine): raise ValueError("wiersze z podziałem linii w środku")
    added = [c for c in cols if c and c not in head]; full = head + added; at = {c: i for i, c in reversed(list(enumerate(full))) if c}; src = {c: i for i, c in reversed(list(enumerate(cols))) if c}
    get = lambda r, where, c: r[where[c]].strip() if c in where and where[c] < len(r) else ""
    key = lambda r, where: (get(r, where, "Season"), get(r, where, who[0]), get(r, where, who[1])); score = lambda r, where: (get(r, where, who[2]), get(r, where, who[3]))
    known, place = defaultdict(list), {}
    # Numer linii każdego zapisanego wiersza: puste linie w pliku pomijamy.
    numbers = iter([i for i, x in enumerate(lines) if x][1:])
    for r in mine:
        if not any(r): continue
        n = next(numbers)
        if get(r, at, "Date") and get(r, at, who[0]): known[key(r, at)].append(r); place[id(r)] = n
    def write(values: list[str]) -> str:
        out = io.StringIO(); csv.writer(out, lineterminator="").writerow(values); return out.getvalue()
    fresh, filled, other = [], 0, []
    for r in theirs:
        if not get(r, src, "Date") or not get(r, src, who[0]) or not all(score(r, src)): continue
        when, had = day(get(r, src, "Date")), known.get(key(r, src), [])
        hit = next((x for x in had if day(get(x, at, "Date")) == when), None) or next((x for x in had if score(x, at) == score(r, src) and abs((day(get(x, at, "Date")) - when).days) <= SAME_DAYS), None)
        if hit is None:
            row = [""] * len(full)
            for c in src:
                if c in at: row[at[c]] = get(r, src, c)
            fresh.append((when, write(row))); known[key(r, src)].append(row); continue
        if all(score(hit, at)) and score(hit, at) != score(r, src): other.append(f"{get(r, src, 'Date')} {' - '.join(key(r, src)[1:])}: u nas {':'.join(score(hit, at))}, w źródle {':'.join(score(r, src))}"); continue
        more = {c: v for c in src if c in at and (v := get(r, src, c)) and not get(hit, at, c)}
        if more and id(hit) in place:
            hit += [""] * (len(full) - len(hit))
            for c, v in more.items(): hit[at[c]] = v
            lines[place[id(hit)]] = write(hit); filled += 1
    info = {"new": len(fresh), "filled": filled, "other": other, "columns": added}
    if not fresh and not filled: return old, info
    if added: lines[0] = write(full)
    while lines and not lines[-1]: lines.pop()
    return (end.join([*lines, *(x for _, x in sorted(fresh, key=lambda x: x[0]))]) + end).encode(enc), info


def fetch(url: str, mark: dict) -> tuple[bytes | None, dict]:
    """Treść i nowy znacznik; None, gdy plik na stronie jest ten sam co ostatnio."""
    ask = {h: mark[k] for h, k in (("If-None-Match", "etag"), ("If-Modified-Since", "modified")) if mark.get(k)}
    r = requests.get(url, timeout=30, headers=ask)
    if r.status_code == 304: return None, mark
    r.raise_for_status(); return r.content, {k: v for k, h in (("etag", "ETag"), ("modified", "Last-Modified")) if (v := r.headers.get(h))}


def main(season="2026_2027"):
    code, failed = season[2:4] + season[7:9], []; marks = json.loads(MARKS.read_text()) if MARKS.exists() else {}
    jobs = [(k, ROOT / f / f"{season}.csv", f"https://www.football-data.co.uk/mmz4281/{code}/{k}.csv") for k, f in FILES.items()] + [(k, ROOT / f / f"{k}.csv", f"https://www.football-data.co.uk/new/{k}.csv") for k, f in EXTRA.items()]
    for league, path, url in jobs:
        try:
            raw, mark = fetch(url, marks.get(url, {}))
            if raw is None: print(f"{league}: bez zmian na stronie, nie pobrano")
            else:
                old = path.read_bytes(); out, info = merge(old, raw, league)
                if out != old: path.write_bytes(out)
                print(f"{league}: nowe mecze {info['new']}, uzupełnione {info['filled']}" + (f", nowe kolumny {info['columns']}" if info["columns"] else ""))
                for x in info["other"]: print(f"::warning::{league}: inny wynik w źródle, zostaje nasz: {x}")
                if mark: marks[url] = mark
        except (requests.RequestException, OSError, ValueError, csv.Error, IndexError) as e: failed.append(league); print(f"::warning::{league}: bez zmian ({type(e).__name__}: {str(e)[:200]})")
        time.sleep(1)
    MARKS.write_text(json.dumps(marks, indent=1, sort_keys=True) + "\n")
    if len(failed) == len(jobs): sys.exit("żaden plik nie został pobrany")


if __name__ == "__main__":
    main(*sys.argv[1:])
