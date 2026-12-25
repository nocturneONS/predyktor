"""Podgląd MoviOdds (kursy bet365): zakres, rynki i średnia marża. Tylko odczyt; log bez kursów i bez klucza (repozytorium jest publiczne)."""
from __future__ import annotations

import collections
import json
import os
import statistics
import urllib.error
import urllib.request

SPORTS = ("soccer", "tennis", "basketball", "ice_hockey", "esports")


def margin(quotes: list[dict]) -> float | None:
    """Suma odwrotności kursów rynku na zwycięzcę: 2 albo 3 wyniki."""
    odds = [float(q["odds_dec"]) for q in quotes if q.get("odds_dec") and float(q["odds_dec"]) > 1]
    return sum(1 / o for o in odds) if len(odds) in (2, 3) and len(odds) == len(quotes) else None


def summary(sport: str, data: dict) -> dict:
    matches = [m for m in data.get("matches", []) if not m.get("in_play")]
    groups, margins = collections.Counter(), collections.defaultdict(list)
    for m in matches:
        by = collections.defaultdict(list)
        for q in m.get("quotes", []):
            by[(q.get("group_id"), q.get("group_name"), q.get("line"))].append(q)
        for name in {(g, n) for g, n, _ in by}:
            groups[f"{name[0]} {name[1]}"] += 1
        for (g, n, line), quotes in by.items():
            value = margin(quotes)
            if value and line in (None, ""):
                margins[f"{g} {n}"].append(value)
    return {"sport": sport, "top": sorted(k for k in data if k != "matches"), "matches": len(matches),
            "fields": sorted({k for m in matches[:5] for k in m}), "quote_fields": sorted({k for m in matches[:5] for q in m.get("quotes", [])[:9] for k in q}),
            "leagues": collections.Counter(str(m.get("league")) for m in matches).most_common(45), "groups": groups.most_common(25),
            "margins": {k: [len(v), round(statistics.mean(v), 3)] for k, v in margins.items() if len(v) >= 3}}


def shape(sport: str, data: dict) -> dict:
    """Budowa jednego meczu bez kursów: jak dostawca podpisuje rynki i wyniki."""
    matches = [m for m in data.get("matches", []) if not m.get("in_play") and str(m.get("league")) in ("England Premier League", "United Cup", "NBA", "NHL")]
    m = max(matches, key=lambda x: len(x.get("quotes", [])), default=None)
    keys = ("group_id", "group_name", "market_id", "label", "side", "line", "handicap", "n2")
    return {"shape": sport, "match": {k: m.get(k) for k in ("id", "home", "away", "league", "region", "kickoff_utc", "virtual", "last_seen")}, "quotes": [[q.get(k) for k in keys] for q in m["quotes"]][:45]} if m else {"shape": sport}


def main() -> None:
    for sport in SPORTS:
        request = urllib.request.Request(f"https://moviodds.com/odds?sport={sport}", headers={"X-API-Key": os.environ["MOVIODDS_API_KEY"], "User-Agent": "owltips/1.0 (+https://owltips.app)"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.load(response)
                print(json.dumps(summary(sport, data), ensure_ascii=False))
                print(json.dumps(shape(sport, data), ensure_ascii=False))
        except urllib.error.HTTPError as error:
            print(json.dumps({"sport": sport, "status": error.code}))


if __name__ == "__main__":
    main()
