"""Cechy przedmeczowe NBA. Zasada: do meczu wchodzi wyłącznie to, co było znane przed nim.

Skład: kto zagrał (minuty > 0) zastępuje raport kontuzji; waga zawodnika to jego WCZEŚNIEJSZE minuty, nie minuty z tego meczu.
"""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

ARCHIVE = Path(__file__).resolve().parents[1] / "archiwum" / "NBA" / "kaggle"
CODES = dict(atl=1610612737, bos=1610612738, cle=1610612739, no=1610612740, chi=1610612741, dal=1610612742, den=1610612743, gs=1610612744, hou=1610612745, lac=1610612746,
             lal=1610612747, mia=1610612748, mil=1610612749, min=1610612750, bkn=1610612751, ny=1610612752, orl=1610612753, ind=1610612754, phi=1610612755, phx=1610612756,
             por=1610612757, sac=1610612758, sa=1610612759, okc=1610612760, tor=1610612761, utah=1610612762, mem=1610612763, wsh=1610612764, det=1610612765, cha=1610612766)
FEATURES = ["net", "off_h", "off_a", "def_h", "def_a", "pace", "value", "plus", "missing", "b2b_h", "b2b_a", "rest", "playoffs", "elo", "games"]


def load() -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    def read(name: str) -> pd.DataFrame:
        d = pd.concat([pd.read_csv(f, low_memory=False).assign(season=int(f.name[:4]) + 1) for f in sorted(ARCHIVE.glob(f"*-{name}.csv.gz"))])
        return d.assign(gameDate=pd.to_datetime(d["gameDate"]))
    players, teams = read("player-games"), read("team-games")
    teams = teams[teams["gameId"].isin(players["gameId"].unique()) & teams["teamId"].isin(CODES.values())]
    odds = pd.read_csv(ARCHIVE / "odds-2007-2026.csv.gz")
    return players, teams, odds


def attach_odds(games: pd.DataFrame, odds: pd.DataFrame) -> pd.DataFrame:
    o = odds.assign(day=pd.to_datetime(odds["date"]), home_id=odds["home"].map(CODES), away_id=odds["away"].map(CODES))
    # spread jest dodatni; znak daje faworyt. line = oczekiwana przewaga gospodarza.
    o["line"] = o["spread"] * np.where(o["whos_favored"] == "home", 1, -1)
    dec = lambda m: np.where(m > 0, 1 + m / 100, 1 - 100 / m)
    qh, qa = 1 / dec(o["moneyline_home"]), 1 / dec(o["moneyline_away"])
    o["market"] = qh / (qh + qa)
    cols = ["day", "home_id", "away_id", "line", "total", "market", "score_home", "score_away"]
    a = games.merge(o[cols], on=["day", "home_id", "away_id"], how="left")
    # Boisko neutralne: źródła różnie wskazują gospodarza.
    f = o.rename(columns={"home_id": "away_id", "away_id": "home_id"}).assign(line=-o["line"], market=1 - o["market"], score_home=o["score_away"], score_away=o["score_home"])[cols]
    b = games.merge(f, on=["day", "home_id", "away_id"], how="left")
    for c in cols[3:]:
        a[c] = a[c].fillna(b[c])
    return a


def build(players: pd.DataFrame, teams: pd.DataFrame, half: float = 30, carry: float = 0.45, p_half: float = 60, box_reg: float = 120, pm_reg: float = 2000, elo_k: float = 0.035,
          dry: bool = False, fixtures: pd.DataFrame | None = None) -> pd.DataFrame:
    """Jedno przejście po meczach w kolejności czasu; stan drużyn i zawodników aktualizowany dopiero po meczu.

    dry: bez wiedzy o składzie (właściciel, 27.12.2026): grają wszyscy, którzy zagrali w drużynie w ostatnich 3 tygodniach.
    fixtures: nadchodzące mecze (gameId, gameDate, teamId, teamId_a, season, gameType); dostają cechy, ale niczego nie zmieniają poza dniem odpoczynku.
    """
    poss = teams["fieldGoalsAttempted"] - teams["reboundsOffensive"] + teams["turnovers"] + 0.44 * teams["freeThrowsAttempted"]
    t = teams.assign(poss=poss, mins=teams["numMinutes"].where(teams["numMinutes"] >= 200, 240))
    h = t[t["home"] == 1].drop_duplicates("gameId"); a = t[t["home"] == 0].drop_duplicates("gameId")
    m = h.merge(a, on="gameId", suffixes=("", "_a")).sort_values(["gameDate", "gameId"])
    m["future"] = False
    if fixtures is not None and len(fixtures):
        m = pd.concat([m, fixtures.assign(future=True)], ignore_index=True)  # zawsze na końcu, w kolejności rozpoczęcia
    p = players[players["numMinutes"].fillna(0) > 0]
    # Wkład na mecz: uproszczony wskaźnik z całej linii statystyk, rozliczany na minutę.
    gmsc = (p["points"] + 0.4 * p["fieldGoalsMade"] - 0.7 * p["fieldGoalsAttempted"] - 0.4 * (p["freeThrowsAttempted"] - p["freeThrowsMade"]) + 0.7 * p["reboundsOffensive"]
            + 0.3 * p["reboundsDefensive"] + p["steals"] + 0.7 * p["assists"] + 0.7 * p["blocks"] - 0.4 * p["foulsPersonal"] - p["turnovers"])
    box: dict = defaultdict(list)
    for g, team, pid, mi, gs, pm in zip(p["gameId"], p["playerteamId"], p["personId"], p["numMinutes"], gmsc, p["plusMinusPoints"].fillna(0)):
        box[(g, team)].append((pid, mi, gs, pm))
    d_t, d_p = 0.5 ** (1 / half), 0.5 ** (1 / p_half)
    T: dict = defaultdict(lambda: [0.0, 0.0, 0.0, 0.0, 0]); elo: dict = defaultdict(float); last: dict = {}; P: dict = {}; roster: dict = defaultdict(dict)
    lg = [108.0, 97.0]; cur = None; out = []
    # T = [atak, obrona, tempo] jako odchylenia od ligi, waga, mecze w sezonie.
    for r in m.itertuples():
        if r.season != cur:
            for k in T:
                T[k][0] *= carry; T[k][1] *= carry; T[k][2] *= carry; T[k][3] *= 0.4; T[k][4] = 0
            for k in elo:
                elo[k] *= 0.75
            for v in P.values():
                v[0] *= 0.6; v[1] *= 0.6; v[2] *= 0.6; v[3] *= 0.3; v[4] *= 0.3
            roster.clear(); cur = r.season
        H, A = T[r.teamId], T[r.teamId_a]
        day = r.gameDate.normalize()
        rest = [min((day - last[k]).days, 5) if k in last else 5 for k in (r.teamId, r.teamId_a)]

        def lineup(team: int) -> tuple[float, float, float]:
            here = set(roster[team]) if dry else {x[0] for x in box[(r.gameId, team)]}
            known = [(v, pid in here) for pid, v in ((q, P[q]) for q in set(roster[team]) | here if q in P)]
            rows = []  # (oczekiwane minuty, wartość na minutę, czy gra)
            for v, plays in known:
                emin = v[4] / v[3] if v[3] > 0.2 else 8.0
                rate = (v[1] + 0.42 * box_reg) / (v[0] + box_reg); pm = v[2] / (v[0] + pm_reg)
                rows.append((emin, rate - 0.42, pm, plays))
            playing = [(e, q, pm) for e, q, pm, ok in rows if ok]
            tot = sum(e for e, _, _ in playing)
            scale = 240 / tot if tot > 60 else 0
            full = sum(e * q for e, q, _ in playing) * scale
            plus = sum(e * pm for e, _, pm in playing) * scale
            missing = sum(e * max(q + 0.12, 0) for e, q, _, ok in rows if not ok and e >= 12)
            return full, plus, missing
        (vh, lh, mh), (va, la, ma) = lineup(r.teamId), lineup(r.teamId_a)
        out.append(dict(gameId=r.gameId, season=r.season, date=r.gameDate, day=day, home_id=r.teamId, away_id=r.teamId_a, hs=r.teamScore, as_=r.teamScore_a, ot=r.mins > 245,
                        net=(H[0] - H[1]) - (A[0] - A[1]), off_h=H[0], off_a=A[0], def_h=H[1], def_a=A[1], pace=lg[1] + H[2] + A[2], lg=lg[0], value=vh - va, plus=lh - la, missing=mh - ma, miss_sum=mh + ma,
                        b2b_h=float(rest[0] == 1), b2b_a=float(rest[1] == 1), rest=float(rest[0] - rest[1]),
                        playoffs=float(str(r.gameType) == "Playoffs"), elo=elo[r.teamId] - elo[r.teamId_a], games=float(min(H[4], A[4]))))
        if r.future:
            last[r.teamId] = last[r.teamId_a] = day
            continue
        # --- po meczu ---
        ps = max((r.poss + r.poss_a) / 2, 70); per48 = ps * 240 / r.mins
        oh, oa = 100 * r.teamScore / ps, 100 * r.teamScore_a / ps
        e_h, e_a = lg[0] + H[0] + A[1] + 1.1, lg[0] + A[0] + H[1] - 1.1
        for S, o_err, d_err in ((H, oh - e_h, oa - e_a), (A, oa - e_a, oh - e_h)):
            S[3] = S[3] * d_t + 1; k = 1 / (S[3] + 6)
            S[0] += k * o_err * 1.0; S[1] += k * d_err * 1.0; S[2] += 0.5 * k * (per48 - lg[1] - H[2] - A[2]); S[4] += 1
        lg[0] += 0.004 * ((oh + oa) / 2 - lg[0]); lg[1] += 0.004 * (per48 - lg[1])
        mg = float(np.clip(r.teamScore - r.teamScore_a, -28, 28)); x = elo_k * (mg - (elo[r.teamId] - elo[r.teamId_a] + 2.2)); elo[r.teamId] += x; elo[r.teamId_a] -= x
        for team in (r.teamId, r.teamId_a):
            last[team] = day; seen = set()
            for pid, mi, gs, pm in box[(r.gameId, team)]:
                v = P.setdefault(pid, [0.0, 0.0, 0.0, 0.0, 0.0]); seen.add(pid)
                v[0] = v[0] * d_p + mi; v[1] = v[1] * d_p + gs; v[2] = v[2] * d_p + pm; v[3] = v[3] * 0.9 + 1; v[4] = v[4] * 0.9 + mi
                roster[team][pid] = r.gameDate
                for other in list(roster):  # transfer: zawodnik należy tylko do ostatniej drużyny
                    if other != team: roster[other].pop(pid, None)
            for pid in [q for q, when in roster[team].items() if (r.gameDate - when).days > 21]:
                roster[team].pop(pid)  # długa nieobecność: siła drużyny już ją uwzględnia
    return pd.DataFrame(out)
