"""Archiwum meczów Euroligi od 2016/17, czyli od ligi „każdy z każdym”. Źródło: Wikipedia (CC BY-SA 4.0), te same artykuły, z których jest tabela.

python -m euroleague.archive  -> archiwum/Euroliga/games.csv (zakończone sezony; trwający model czyta na bieżąco)
"""
from __future__ import annotations

import csv
import re
import sys
import unicodedata
from pathlib import Path

from standings.euroleague import boxes, code, day_of

OUT = Path(__file__).resolve().parent.parent / "archiwum" / "Euroliga" / "games.csv"
FIRST = 2016
FIELDS = ["season", "stage", "day", "home", "away", "hs", "as", "ot"]
STAGES = {"regular": ["{s} EuroLeague regular season", "{s} EuroLeague Regular Season"], "playin": ["{e} EuroLeague Play-In Showdown", "{e} EuroLeague play-in", "{s} EuroLeague Play-In"],
          "playoffs": ["{e} EuroLeague Playoffs", "{e} EuroLeague playoffs", "{s} EuroLeague Playoffs"], "final4": ["{e} EuroLeague Final Four", "{s} EuroLeague Final Four"]}


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFKD", text.lower().replace("ı", "i").replace("ş", "s")).encode("ascii", "ignore").decode()).strip("-")


def team(cell: str) -> str | None:
    """Kluby z obecnej ligi mają nasz skrót, pozostałe nazwę artykułu: sponsor w wyświetlanej nazwie zmienia się co sezon."""
    from standings.build import plain
    links = [m[1].split("#")[0].strip() for m in re.finditer(r"\[\[([^\]|]+)(?:\|[^\]]*)?\]\]", cell) if not re.match(r"(?:File|Image):", m[1])]; shown = plain(cell)
    for x in (shown, *links):
        if c := code(x): return c
    name = slug(links[-1] if links else shown); return name or None


def read(text: str) -> tuple[list[tuple], int]:
    """(dzień, gospodarz, gość, punkty, punkty, dogrywka) i liczba zapisów, których nie odczytaliśmy."""
    from standings.build import plain
    out, odd = [], 0; text = re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref.*?</ref>", "", text, flags=re.S)
    for b in boxes(text):
        pick = lambda *k: next((b[x] for x in k if b.get(x)), ""); got = [re.search(r"\d{2,3}", plain(pick(*k))) for k in (("scorea", "score1"), ("scoreb", "score2"))]
        if not all(got): continue
        x, y = (int(g[0]) for g in got); h, a, d = team(pick("teama", "team1")), team(pick("teamb", "team2")), day_of(pick("date"))
        if not h or not a or h == a or not d or x == y or min(x, y) < 30: odd += 1; continue
        out.append((d, h, a, x, y, any(re.fullmatch(r"(ot|ot\d|overtime|\dot)", k) and re.search(r"\d", v) for k, v in b.items())))
    return sorted(set(out)), odd


def page(titles: list[str]) -> str:
    import requests

    from standings.build import get
    for t in titles:
        for _ in range(3):
            try: text = get("https://en.wikipedia.org/w/index.php", params={"title": t, "action": "raw"}).text
            except requests.HTTPError: text = ""
            m = re.match(r"\s*#redirect\s*\[\[([^\]#|]+)", text, re.I)
            if not m: break
            t = m[1]
        if len(text) > 500: return text
    return ""


def season(y: int, stages=STAGES) -> list[dict]:
    s, e, out = f"{y}–{str(y + 1)[2:]}", str(y + 1), []
    for stage, titles in stages.items():
        text = page([t.format(s=s, e=e) for t in titles]); got, odd = read(text)
        print(f"{s} {stage}: znaków {len(text)}, mecze {len(got)}, nieodczytane {odd}")
        out += [dict(season=y, stage=stage, day=d.isoformat(), home=h, away=a, hs=x, **{"as": z}, ot=int(o)) for d, h, a, x, z, o in got]
    return out


def main(last: int) -> None:
    rows = [r for y in range(FIRST, last + 1) for r in season(y)]; seen, unique = set(), []
    for r in rows:
        k = (r["day"], r["home"], r["away"])
        if k not in seen: seen.add(k); unique.append(r)
    print("kluby:", ", ".join(sorted({r["home"] for r in unique} | {r["away"] for r in unique})))
    if len(unique) < 2000: sys.exit(f"za mało meczów: {len(unique)}")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", encoding="utf-8", newline="") as f: w = csv.DictWriter(f, FIELDS); w.writeheader(); w.writerows(unique)
    print(f"zapisane {len(unique)}")


if __name__ == "__main__":
    from datetime import date
    t = date.today(); main((t.year if t.month > 7 else t.year - 1) - 1)
