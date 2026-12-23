"""Prognozy na nadchodzące mecze i sygnały z porównania z kursami.

python -m football.predict fixtures.json predictions.json
Wejście: [{id, league, start (ISO, UTC), home, away, odds: {home, draw, away, over25, under25, btts_yes, btts_no}, open: {...}}]

Remis nigdy nie jest typem ani sygnałem (decyzja właściciela, 23.12.2026). Model nadal liczy jego szansę,
bo bez niej szanse gospodarza i gościa byłyby zawyżone; kurs na remis służy tylko do zdjęcia marży.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from football.data import fair, features, load, targets
from football.model import CHOSEN, START, fit_predict
from football.names import index, match

VERSION = "v1"
MAX_AGE_DAYS = 28   # starsze wyniki ligi = model nie zna formy, więc nie prognozuje
AGAINST = 0.10      # rynek daje stronie o tyle więcej niż model
DROP = 0.04         # spadek kursu na gole od pierwszego odczytu


def market_signals(p: dict, odds: dict, opened: dict) -> list[dict]:
    """Tylko kierunek. Czy typ się opłaca, zależy od kursu dostępnego jeszcze u innego bukmachera."""
    out = []
    if all(odds.get(k) for k in ("home", "draw", "away")):
        m = fair(pd.DataFrame([[odds["home"], odds["draw"], odds["away"]]], columns=["h", "d", "a"]), ["h", "d", "a"])[0]
        for pick, q in (("home", m[0]), ("away", m[2])):
            if np.isfinite(q) and q - p[pick] >= AGAINST:
                out.append({"type": "market_against_model", "pick": pick, "model": round(p[pick], 3), "market": round(float(q), 3)})
    for pick in ("over25", "under25"):
        if odds.get(pick) and opened.get(pick) and opened[pick] / odds[pick] - 1 >= DROP:
            out.append({"type": "odds_drop", "pick": pick, "from": opened[pick], "to": odds[pick]})
    return out


def predict(fixtures: list[dict], archive: pd.DataFrame | None = None) -> dict:
    d = load() if archive is None else archive
    recent = d[d["date"] >= d["date"].max() - pd.Timedelta(days=400)]
    season = {lg: g[g["season"] == g["season"].max()] for lg, g in recent.groupby("Div")}
    names = {lg: index(lg, set(g["Home"]) | set(g["Away"])) for lg, g in season.items()}
    last = d.groupby("Div")["date"].max()
    rows, skipped = [], []
    for f in sorted(fixtures, key=lambda f: f["start"]):
        lg, when = f["league"], pd.Timestamp(f["start"]).tz_convert("Europe/London").tz_localize(None).normalize()
        home, away = (match(names.get(lg, {}), f[s]) for s in ("home", "away"))
        why = ("unknown_league" if lg not in last else "unknown_team" if not home or not away or home == away
               else "stale_results" if (when - last[lg]).days > MAX_AGE_DAYS else "already_in_archive" if when <= last[lg] else None)
        if why:
            skipped.append({"id": f["id"], "league": lg, "home": f["home"], "away": f["away"], "reason": why, "missing": [f[s] for s, t in (("home", home), ("away", away)) if not t]})
        else:
            rows.append({"Div": lg, "date": when, "Home": home, "Away": away, "fixture": f})
    if not rows:
        return {"model": VERSION, "predictions": [], "skipped": skipped}
    n = len(d)
    full = pd.concat([d, pd.DataFrame(rows)], ignore_index=True)
    X, _, ready = features(full)
    known = full.iloc[:n]
    Y = targets(known)
    tr = np.r_[ready[:n] & (known["date"] >= START).values, np.zeros(len(rows), bool)]
    te = np.r_[np.zeros(n, bool), np.ones(len(rows), bool)]
    P = {t: fit_predict(CHOSEN[t], X, np.r_[y, np.zeros(len(rows), int)], tr, te) for t, y in Y.items()}
    out = []
    for i, r in enumerate(rows):
        f = r["fixture"]
        if not ready[n + i]:
            skipped.append({"id": f["id"], "league": r["Div"], "home": f["home"], "away": f["away"], "reason": "too_few_matches", "missing": []})
            continue
        p = {"home": P["1x2"][i, 0], "away": P["1x2"][i, 2], "over25": P["o25"][i, 1], "under25": P["o25"][i, 0], "btts_yes": P["btts"][i, 1], "btts_no": P["btts"][i, 0]}
        p = {k: float(v) for k, v in p.items()}
        out.append({"id": f["id"], "league": r["Div"], "start": f["start"], "home": r["Home"], "away": r["Away"],
                    "p": {k: round(v, 4) for k, v in p.items()}, "signals": market_signals(p, f.get("odds") or {}, f.get("open") or {})})
    return {"model": VERSION, "results_to": {k: str(v.date()) for k, v in last.items()}, "predictions": out, "skipped": skipped}


if __name__ == "__main__":
    r = predict(json.loads(Path(sys.argv[1]).read_text()))
    Path(sys.argv[2]).write_text(json.dumps(r, ensure_ascii=False, indent=1))
    # Repozytorium jest publiczne: w logach tylko liczby, bez prognoz.
    print(f"prognozy: {len(r['predictions'])}, pominięte: {len(r['skipped'])}")
