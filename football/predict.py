"""Prognozy na nadchodzące mecze i sygnały z porównania z kursami.

python -m football.predict fixtures.json predictions.json
Wejście: [{id, league, start (ISO, UTC), home, away, books: [{provider, odds: {home, draw, away, over25, under25, btts_yes, btts_no}, open: {...}}]}]

Remis nigdy nie jest typem ani sygnałem (decyzja właściciela, 23.12.2026); wyjątek to MLS (30.12.2026, 12:34), gdzie propozycję remisu liczy serwer z szans gospodarza i gościa. Model nadal liczy jego szansę,
bo bez niej szanse gospodarza i gościa byłyby zawyżone; kurs na remis służy tylko do zdjęcia marży.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from football.data import EXTRA, fair, features, load, targets, with_extra
from football.model import CHOSEN, START, fit_predict
from football.names import index, match

VERSION = "v1"
MAX_AGE_DAYS = 28   # starsze wyniki ligi = model nie zna formy, więc nie prognozuje
EXTRA_AGE_DAYS = 130  # MLS: przerwa między sezonami trwa ponad trzy miesiące, a pierwsze kolejki były w egzaminie
AGAINST = 0.10      # rynek daje stronie o tyle więcej niż model


def best_price(books: list[dict], pick: str) -> tuple[float, str] | None:
    """Najwyższy aktywny kurs i bukmacher, który go daje."""
    return max(((b["odds"][pick], b["provider"]) for b in books if b["odds"].get(pick)), default=None)


def market_signals(p: dict, books: list[dict]) -> list[dict]:
    """books: [{provider, odds}]. Ruch kursu nie jest sygnałem (decyzja właściciela, 23.12.2026). Kierunek liczymy ze średniej rynku, a cenę bierzemy najlepszą z dostępnych."""
    out = []
    full = [b["odds"] for b in books if all(b["odds"].get(k) for k in ("home", "draw", "away"))]
    if full:
        m = np.nanmean(fair(pd.DataFrame([[o["home"], o["draw"], o["away"]] for o in full], columns=["h", "d", "a"]), ["h", "d", "a"]), axis=0)
        for pick, q in (("home", m[0]), ("away", m[2])):
            if np.isfinite(q) and q - p[pick] >= AGAINST:
                price, provider = best_price(books, pick)
                out.append({"type": "market_against_model", "pick": pick, "price": price, "provider": provider, "model": round(p[pick], 3), "market": round(float(q), 3), "books": len(full)})
    return out


def team_names(d: pd.DataFrame) -> dict[str, dict[str, str]]:
    """Słownik nazw drużyn grających w bieżącym sezonie, osobno dla ligi."""
    out = {}
    for lg, g in d[d["date"] >= d["date"].max() - pd.Timedelta(days=400)].groupby("Div"):
        now = g[g["season"] == g["season"].max()]
        out[lg] = index(lg, set(now["Home"]) | set(now["Away"]))
    return out


def predict(fixtures: list[dict], archive: pd.DataFrame | None = None) -> dict:
    """12 lig liczymy tak jak dotąd, bez meczów MLS. MLS ma własne przejście na wszystkich ligach razem: same mecze MLS nie dawały lepszego wyniku."""
    d = with_extra(load()) if archive is None else archive; main = d[~d["Div"].isin(EXTRA)].reset_index(drop=True)
    extra = [f for f in fixtures if f["league"] in EXTRA]; r = run([f for f in fixtures if f["league"] not in EXTRA], main)
    if not extra: return r
    e = run(extra, d); return {"model": VERSION, "results_to": r.get("results_to", {}) | e.get("results_to", {}), "predictions": r["predictions"] + e["predictions"], "skipped": r["skipped"] + e["skipped"]}


def run(fixtures: list[dict], d: pd.DataFrame) -> dict:
    names = team_names(d)
    last = d.groupby("Div")["date"].max()
    rows, skipped = [], []
    for f in sorted(fixtures, key=lambda f: f["start"]):
        lg, when = f["league"], pd.Timestamp(f["start"]).tz_convert("Europe/London").tz_localize(None).normalize()
        home, away = (match(names.get(lg, {}), f[s]) for s in ("home", "away"))
        why = ("unknown_league" if lg not in last else "unknown_team" if not home or not away or home == away
               else "stale_results" if (when - last[lg]).days > (EXTRA_AGE_DAYS if lg in EXTRA else MAX_AGE_DAYS) else "already_in_archive" if when <= last[lg] else None)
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
                    "p": {k: round(v, 4) for k, v in p.items()}, "signals": market_signals(p, f.get("books") or [])})
    return {"model": VERSION, "results_to": {k: str(v.date()) for k, v in last.items()}, "predictions": out, "skipped": skipped}


if __name__ == "__main__":
    r = predict(json.loads(Path(sys.argv[1]).read_text()))
    Path(sys.argv[2]).write_text(json.dumps(r, ensure_ascii=False, indent=1))
    # Repozytorium jest publiczne: w logach tylko liczby, bez prognoz.
    print(f"prognozy: {len(r['predictions'])}, pominięte: {len(r['skipped'])}")
