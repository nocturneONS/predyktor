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


# NYK – SAS z bet365.fr, zapisane przez właściciela 25.12.2026 o 07:40 UTC (kursy ułamkowe): czy MoviOdds pokazuje to samo?
FRENCH = {"id": "199419314", "at": 1798184437, "odds": {"handicap": {"-5.5": "50/53", "+5.5": "50/57"}, "total": {"213.5 o": "25/26", "213.5 u": "25/29"}, "winner": {"SAS": "10/21", "NYK": "7/4"}}}


def compare_french() -> None:
    headers = {"X-API-Key": os.environ["MOVIODDS_API_KEY"], "User-Agent": "owltips/1.0 (+https://owltips.app)"}
    for path in (f"odds?sport=basketball&fi={FRENCH['id']}", f"history?fi={FRENCH['id']}"):
        try:
            with urllib.request.urlopen(urllib.request.Request("https://moviodds.com/" + path, headers=headers), timeout=60) as response:
                data = json.load(response)
        except urllib.error.HTTPError as error:
            print(json.dumps({"path": path, "status": error.code, "body": error.read()[:200].decode(errors="replace")}))
            continue
        if path.startswith("odds"):
            match = next((m for m in data.get("matches", []) if str(m.get("id")) == FRENCH["id"]), None)
            print(json.dumps({"compare": "now", "found": bool(match), "quotes": [[q.get("label"), q.get("line"), q.get("side"), q.get("handicap"), q.get("odds_frac")] for q in (match or {}).get("quotes", [])]}, ensure_ascii=False))
        else:
            points = data.get("points") or data.get("history") or next((v for v in data.values() if isinstance(v, list)), [])
            print(json.dumps({"compare": "history", "keys": list(data), "points": len(points), "sample": points[-40:]}, ensure_ascii=False)[:6000])


def main() -> None:
    compare_french()
    for sport in SPORTS:
        request = urllib.request.Request(f"https://moviodds.com/odds?sport={sport}", headers={"X-API-Key": os.environ["MOVIODDS_API_KEY"], "User-Agent": "owltips/1.0 (+https://owltips.app)"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                print(json.dumps(summary(sport, json.load(response)), ensure_ascii=False))
        except urllib.error.HTTPError as error:
            print(json.dumps({"sport": sport, "status": error.code}))


if __name__ == "__main__":
    main()
