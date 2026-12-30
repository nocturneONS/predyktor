"""Wczytanie archiwum piłkarskiego i cechy przedmeczowe (tylko informacje znane przed meczem, bez kursów)."""
from __future__ import annotations

from collections import defaultdict, deque
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import poisson

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "archiwum" / "Football"
LEAGUES = ["B1", "D1", "E0", "E1", "F1", "G1", "I1", "N1", "P1", "SC0", "SP1", "T1"]
EXTRA = {"MLS": "USA/USA.csv"}  # ligi z uboższego pliku: same wyniki i kursy, bez strzałów (MLS: właściciel, 30.12.2026, 12:34)
ODDS = [p + o for p in ("Avg", "Max", "AvgC", "MaxC") for o in ("H", "D", "A", ">2.5", "<2.5")]
RENAME = {"HomeTeam": "Home", "AwayTeam": "Away", "FTHG": "HG", "FTAG": "AG"}
LEGACY = {"BbAvH": "AvgH", "BbAvD": "AvgD", "BbAvA": "AvgA", "BbMxH": "MaxH", "BbMxD": "MaxD", "BbMxA": "MaxA",
          "BbAv>2.5": "Avg>2.5", "BbAv<2.5": "Avg<2.5", "BbMx>2.5": "Max>2.5", "BbMx<2.5": "Max<2.5"}
G = np.arange(11)


def load() -> pd.DataFrame:
    """12 lig z pełnymi statystykami; mecze bez wyniku i walkowery bez statystyk są pomijane."""
    frames = []
    for path in sorted(ARCHIVE.rglob("*.csv")):
        try:
            d = pd.read_csv(path, encoding="utf-8-sig", low_memory=False)
        except UnicodeDecodeError:
            d = pd.read_csv(path, encoding="cp1252", low_memory=False)
        d.columns = [str(c).strip() for c in d.columns]
        if "Div" not in d:
            continue
        d = d.rename(columns=RENAME)
        for old, new in LEGACY.items():
            if old in d and new not in d:
                d[new] = d[old]
        frames.append(d.reindex(columns=["Div", "Date", "Home", "Away", "HG", "AG", "HS", "AS", "HST", "AST", *ODDS]).assign(season=path.stem))
    d = pd.concat(frames, ignore_index=True).dropna(subset=["Date", "Home", "Away"])
    raw = d["Date"].astype(str).str.strip()
    d["date"] = pd.to_datetime(raw, format="%d/%m/%Y", errors="coerce").fillna(pd.to_datetime(raw, format="%d/%m/%y", errors="coerce"))
    for c in ["HG", "AG", "HS", "AS", "HST", "AST", *ODDS]:
        d[c] = pd.to_numeric(d[c], errors="coerce")
    d = d[d["Div"].isin(LEAGUES) & d["date"].notna() & d["HG"].notna() & d["AG"].notna()]
    d = d[~((d["season"] >= "2017") & d["HST"].isna() & ((d["HG"] - d["AG"]).abs() == 3))]
    d["Home"], d["Away"] = d["Home"].str.strip(), d["Away"].str.strip()
    return d.sort_values(["date", "Div", "Home"], kind="stable").reset_index(drop=True)


def load_extra(root: Path = ARCHIVE) -> pd.DataFrame:
    """MLS w kształcie z load(). Osobno, żeby prognozy 12 lig się nie zmieniły. Sezon to rok albo „2027/2028”."""
    frames = []
    for div, name in EXTRA.items():
        d = pd.read_csv(root / name, encoding="utf-8-sig", low_memory=False); d.columns = [str(c).strip() for c in d.columns]
        d["date"] = pd.to_datetime(d["Date"].astype(str).str.strip(), format="%d/%m/%Y", errors="coerce"); d["Div"], d["season"] = div, d["Season"].astype(str).str.strip()
        for c in ("HG", "AG"): d[c] = pd.to_numeric(d[c], errors="coerce")
        d = d[d["date"].notna() & d["HG"].notna() & d["AG"].notna()]
        frames.append(d.reindex(columns=["Div", "Date", "Home", "Away", "HG", "AG", "HS", "AS", "HST", "AST", *ODDS, "season", "date"]).assign(Home=d["Home"].str.strip(), Away=d["Away"].str.strip()))
    d = pd.concat(frames, ignore_index=True)
    for c in ["HS", "AS", "HST", "AST", *ODDS]: d[c] = pd.to_numeric(d[c], errors="coerce")
    return d.sort_values(["date", "Div", "Home"], kind="stable").reset_index(drop=True)


def with_extra(d: pd.DataFrame, extra: pd.DataFrame | None = None) -> pd.DataFrame:
    return pd.concat([d, load_extra() if extra is None else extra], ignore_index=True).sort_values(["date", "Div", "Home"], kind="stable").reset_index(drop=True)


def ratings(d: pd.DataFrame, x, y, k: float, season_keep=0.9, k_league=0.003, promoted=0.15):
    """Atak i obrona każdej drużyny, aktualizowane po meczu. Zwraca oczekiwania SPRZED meczu."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    base = np.nanmean(np.r_[x, y][: 2 * len(x)][np.isfinite(np.r_[x, y])][:16000])
    scale = 1 / np.sqrt(base / 1.35)
    att, dfn, mu, home, seen, last, games = {}, {}, {}, {}, defaultdict(int), {}, defaultdict(int)
    day = d["date"].values.astype("datetime64[D]").astype(int)
    out, count, rest = np.empty((len(d), 2)), np.zeros((len(d), 2)), np.full((len(d), 2), np.nan)
    pending, day_of = defaultdict(lambda: [0.0, 0.0]), {}
    for i, (lg, h, a) in enumerate(zip(d["Div"].values, d["Home"].values, d["Away"].values)):
        th, ta = (lg, h), (lg, a)
        if lg not in mu:
            mu[lg], home[lg] = np.log(base), 0.12
        if day_of.get(lg) != day[i]:  # średnia ligi zmienia się dopiero następnego dnia, nie w trakcie kolejki
            mu[lg] += pending[lg][0]; home[lg] += pending[lg][1]
            pending[lg], day_of[lg] = [0.0, 0.0], day[i]
        for q, t in enumerate((th, ta)):
            if t not in att:
                att[t] = dfn[t] = 0.0 if seen[lg] < 200 else -promoted
            else:
                gap = day[i] - last[t]
                rest[i, q] = gap
                if gap > 45:
                    att[t] *= season_keep
                    dfn[t] *= season_keep
            count[i, q] = games[t]
        lh = np.exp(mu[lg] + home[lg] + att[th] - dfn[ta])
        la = np.exp(mu[lg] - home[lg] + att[ta] - dfn[th])
        out[i] = lh, la
        if np.isfinite(x[i]) and np.isfinite(y[i]):
            eh, ea = scale * (x[i] - lh), scale * (y[i] - la)
            att[th] += k * eh; dfn[ta] -= k * eh; att[ta] += k * ea; dfn[th] -= k * ea
            pending[lg][0] += k_league * (eh + ea) / 2; pending[lg][1] += k_league * (eh - ea) / 2
        seen[lg] += 1
        for t in (th, ta):
            last[t] = day[i]; games[t] += 1
    return out, count, rest


def poisson_probs(lam: np.ndarray, rho=-0.05) -> np.ndarray:
    """[1, X, 2, powyżej 2.5, obie strzelą] z tabeli wyników (Dixon–Coles)."""
    l, m = lam[:, 0], lam[:, 1]
    t = poisson.pmf(G[None], l[:, None])[:, :, None] * poisson.pmf(G[None], m[:, None])[:, None, :]
    t[:, 0, 0] *= 1 - l * m * rho; t[:, 0, 1] *= 1 + l * rho; t[:, 1, 0] *= 1 + m * rho; t[:, 1, 1] *= 1 - rho
    t /= t.sum((1, 2), keepdims=True)
    i, j = np.meshgrid(G, G, indexing="ij")
    return np.stack([(t * s).sum((1, 2)) for s in (i > j, i == j, i < j, i + j > 2, (i > 0) & (j > 0))], 1)


def scoring_form(d: pd.DataFrame) -> pd.DataFrame:
    """Forma strzelecka z 5 i 15 ostatnich meczów: gole zdobyte/stracone, mecze z golem, BTTS, celne strzały."""
    hist, rows = defaultdict(lambda: deque(maxlen=15)), np.full((len(d), 24), np.nan)
    for i, (lg, h, a, hg, ag, hs, as_) in enumerate(d[["Div", "Home", "Away", "HG", "AG", "HST", "AST"]].itertuples(index=False)):
        for off, t in ((0, (lg, h)), (12, (lg, a))):
            z = hist[t]
            for o2, n in ((0, 5), (6, 15)):
                if len(z) >= n:
                    u = np.array(list(z)[-n:], float)
                    sot = u[:, 2][np.isfinite(u[:, 2])]
                    rows[i, off + o2: off + o2 + 6] = (u[:, 0].mean(), u[:, 1].mean(), (u[:, 0] > 0).mean(), (u[:, 1] > 0).mean(),
                                                      ((u[:, 0] > 0) & (u[:, 1] > 0)).mean(), sot.mean() if len(sot) else np.nan)
        if np.isfinite(hg) and np.isfinite(ag):  # mecz jeszcze nierozegrany nie wchodzi do formy
            hist[(lg, h)].append((hg, ag, hs)); hist[(lg, a)].append((ag, hg, as_))
    names = [f"{s}{n}_{m}" for s in ("h", "a") for n in (5, 15) for m in ("gf", "ga", "scored", "conceded", "btts", "sot")]
    return pd.DataFrame(rows, columns=names, index=d.index)


def features(d: pd.DataFrame, k=0.02):
    goals, count, rest = ratings(d, d["HG"], d["AG"], k)
    sot, _, _ = ratings(d, d["HST"], d["AST"], k * 0.6, promoted=0.1)
    shots, _, _ = ratings(d, d["HS"], d["AS"], k * 0.35, promoted=0.1)
    has = (d.groupby("Div")["HST"].transform(lambda s: s.notna().cumsum()) > 300).values
    p = poisson_probs(goals)
    f = pd.DataFrame({"g_h": np.log(goals[:, 0]), "g_a": np.log(goals[:, 1]),
                      "sot_h": np.where(has, np.log(sot[:, 0]), np.nan), "sot_a": np.where(has, np.log(sot[:, 1]), np.nan),
                      "sh_h": np.where(has, np.log(shots[:, 0]), np.nan), "sh_a": np.where(has, np.log(shots[:, 1]), np.nan),
                      "p_h": p[:, 0], "p_d": p[:, 1], "p_a": p[:, 2], "p_o25": p[:, 3], "p_btts": p[:, 4],
                      "rest_h": np.clip(rest[:, 0], 0, 30), "rest_a": np.clip(rest[:, 1], 0, 30),
                      "n_h": np.clip(count[:, 0], 0, 60), "n_a": np.clip(count[:, 1], 0, 60), "month": d["date"].dt.month}, index=d.index)
    return pd.concat([f, scoring_form(d)], axis=1), p, (count >= 8).all(1)


def targets(d: pd.DataFrame):
    hg, ag = d["HG"].values, d["AG"].values
    return {"1x2": np.where(hg > ag, 0, np.where(hg == ag, 1, 2)), "o25": (hg + ag > 2.5).astype(int), "btts": ((hg > 0) & (ag > 0)).astype(int)}


def fair(d: pd.DataFrame, cols: list[str]) -> np.ndarray:
    """Prawdopodobieństwa rynku bez marży (metoda potęgowa). Tylko do oceny i sygnałów, nigdy jako cecha modelu."""
    q = 1 / d[cols].values.astype(float)
    ok = np.isfinite(q).all(1) & (q.sum(1) > 1) & (q.sum(1) < 1.25)
    lo, hi = np.full(len(q), 0.5), np.full(len(q), 3.0)
    q0 = np.where(ok[:, None], q, 0.3)
    for _ in range(40):
        mid = (lo + hi) / 2
        s = (q0 ** mid[:, None]).sum(1)
        lo, hi = np.where(s > 1, mid, lo), np.where(s > 1, hi, mid)
    p = q0 ** lo[:, None]
    p[~ok] = np.nan
    return p / p.sum(1, keepdims=True)
