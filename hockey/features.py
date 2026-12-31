"""Cechy przedmeczowe NHL. Do meczu wchodzi tylko to, co było znane przed nim. Bramkarz wyjściowy: ten, który zagrał najdłużej."""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

ARCHIVE = Path(__file__).resolve().parents[1] / "archiwum" / "NHL" / "mecze"
FIX = {"T.B": "TBL", "L.A": "LAK", "N.J": "NJD", "S.J": "SJS", "ARI": "UTA", "PHX": "UTA"}  # Arizona -> Utah: ta sama drużyna
NAMES = {"Anaheim Ducks": "ANA", "Arizona Coyotes": "UTA", "Phoenix Coyotes": "UTA", "Utah Hockey Club": "UTA", "Utah Mammoth": "UTA", "Boston Bruins": "BOS", "Buffalo Sabres": "BUF",
         "Carolina Hurricanes": "CAR", "Columbus Blue Jackets": "CBJ", "Calgary Flames": "CGY", "Chicago Blackhawks": "CHI", "Colorado Avalanche": "COL", "Dallas Stars": "DAL", "Detroit Red Wings": "DET",
         "Edmonton Oilers": "EDM", "Florida Panthers": "FLA", "Los Angeles Kings": "LAK", "Minnesota Wild": "MIN", "Montreal Canadiens": "MTL", "New Jersey Devils": "NJD", "Nashville Predators": "NSH",
         "New York Islanders": "NYI", "New York Rangers": "NYR", "Ottawa Senators": "OTT", "Philadelphia Flyers": "PHI", "Pittsburgh Penguins": "PIT", "Seattle Kraken": "SEA", "San Jose Sharks": "SJS",
         "St. Louis Blues": "STL", "St Louis Blues": "STL", "St.Louis Blues": "STL", "Tampa Bay Lightning": "TBL", "Toronto Maple Leafs": "TOR", "Vancouver Canucks": "VAN", "Vegas Golden Knights": "VGK", "Winnipeg Jets": "WPG", "Washington Capitals": "WSH"}
FEATURES = ["xg", "xg5", "goals", "elo", "goalie_h", "goalie_a", "att_h", "att_a", "def_h", "def_a", "gf_h", "gf_a", "ga_h", "ga_a", "st_h", "st_a", "b2b_h", "b2b_a", "rest", "playoffs", "lg", "backup_h", "backup_a"]


def _read(name: str) -> pd.DataFrame:
    return pd.concat([pd.read_csv(f, low_memory=False) for f in sorted(ARCHIVE.glob(f"*-{name}.csv.gz"))], ignore_index=True)


def load() -> tuple[pd.DataFrame, pd.DataFrame]:
    """(mecze, bramkarze). Jeden wiersz na mecz, z wynikiem po 60 minutach i zwycięzcą po dogrywce lub karnych."""
    t = _read("team-games"); t["team"] = t["team"].replace(FIX); t["opposingTeam"] = t["opposingTeam"].replace(FIX)
    al = t[t["situation"] == "all"].drop_duplicates(["gameId", "team"])
    wide = al
    for sit, tag in (("5on5", "5"), ("5on4", "p"), ("4on5", "k")):
        s = t[t["situation"] == sit].drop_duplicates(["gameId", "team"])[["gameId", "team", "iceTime", "xGoalsFor", "xGoalsAgainst"]]
        wide = wide.merge(s.rename(columns={"iceTime": "ice" + tag, "xGoalsFor": "xf" + tag, "xGoalsAgainst": "xa" + tag}), on=["gameId", "team"], how="left")
    h, a = wide[wide["home_or_away"] == "HOME"], wide[wide["home_or_away"] == "AWAY"]
    m = h.merge(a, on="gameId", suffixes=("", "_a")).sort_values(["gameDate", "gameId"]).reset_index(drop=True)
    m["day"] = pd.to_datetime(m["gameDate"].astype(str))
    ot = m["iceTime"] > 3601
    d = m["goalsFor"] - m["goalsFor_a"]
    m["reg_h"] = m["goalsFor"] - (ot & (d > 0)); m["reg_a"] = m["goalsFor_a"] - (ot & (d < 0)); m["ot"] = ot
    w = winners()
    m = m.merge(w, left_on=["day", "team", "team_a"], right_on=["day", "home", "away"], how="left")
    m["won"] = np.where(d > 0, 1.0, np.where(d < 0, 0.0, m["w"]))
    g = _read("goalie-games"); g = g.sort_values("icetime").drop_duplicates(["gameId", "playerTeam"], keep="last"); g["playerTeam"] = g["playerTeam"].replace(FIX)
    return m.dropna(subset=["won"]).drop_duplicates("gameId").reset_index(drop=True), g


def odds() -> pd.DataFrame:
    o = pd.concat([pd.read_csv(ARCHIVE / f) for f in ("nhl_2025_26_closing_odds.csv.gz", "nhl_2026_27_odds.csv.gz")])
    return pd.DataFrame({"day": pd.to_datetime(o["date_et"]), "home": o["home_team"].map(NAMES), "away": o["away_team"].map(NAMES), "market": o["close_home_win_prob"], "k_total": o["close_total"],
                         "k_over": o["close_over_prob"], "books": o["bookmakers"], "hs": o["home_score"], "as_": o["away_score"], "w": (o["moneyline_winner"] == "home").astype(float)})


def winners() -> pd.DataFrame:
    k = pd.read_csv(ARCHIVE / "winners-2013-2025.csv.gz"); k["day"] = pd.to_datetime(k["day"])
    # Plik z kursami bywa spóźniony o kilka dni, a bez zwycięzcy karnych mecz odpadał i typ zostawał bez rozliczenia (31.12.2026): dopisujemy karne z MoneyPuck.
    p = _read("shootouts").replace({"home": FIX, "away": FIX, "winner": FIX})
    p["day"] = pd.to_datetime(p["gameDate"].astype(str)); p["w"] = (p["winner"] == p["home"]).astype(float)
    return pd.concat([odds()[["day", "home", "away", "w"]], k, p[["day", "home", "away", "w"]]]).dropna().drop_duplicates(["day", "home", "away"])


def build(m: pd.DataFrame, g: pd.DataFrame, half: float = 60, carry: float = 0.8, g_half: float = 40, g_reg: float = 900, elo_k: float = 0.02,
          dry: bool = False, fixtures: pd.DataFrame | None = None) -> pd.DataFrame:
    """dry: bez wiedzy o bramkarzu (właściciel, 27.12.2026): broni ten, kto ostatnio gra najczęściej. fixtures: nadchodzące mecze (gameId, day, team, team_a, season)."""
    m = m.assign(future=False)
    if fixtures is not None and len(fixtures): m = pd.concat([m, fixtures.assign(future=True)], ignore_index=True)
    start = {(a, b): (p, x, s, y) for a, b, p, x, s, y in zip(g["gameId"], g["playerTeam"], g["playerId"], g["flurryAdjustedxGoals"], g["ongoal"], g["goals"])}
    dt, dg = 0.5 ** (1 / half), 0.5 ** (1 / g_half)
    # T: xG za, xG przeciw, xG 5na5 za, przeciw, gole za, przeciw, gra w przewadze netto, waga
    T: dict = defaultdict(lambda: [0.0] * 8); elo: dict = defaultdict(float); last: dict = {}; G: dict = {}; main: dict = defaultdict(lambda: defaultdict(float))
    lg = [2.9, 2.35, 2.9, 0.0]; cur = None; out = []
    for r in m.itertuples():
        if r.season != cur:
            for v in T.values():
                v[:7] = [x * carry for x in v[:7]]; v[7] *= 0.4
            for k in elo: elo[k] *= 0.7
            for v in main.values():
                for k in v: v[k] *= 0.4
            cur = r.season
        H, A = T[r.team], T[r.team_a]
        rest = [min((r.day - last[k]).days, 5) if k in last else 5 for k in (r.team, r.team_a)]
        gs = []
        for team in (r.team, r.team_a):
            s = None if dry else start.get((r.gameId, team)); fav = max(main[team], key=main[team].get) if main[team] else None
            pid = s[0] if s else fav; v = G.get(pid, [0.0, 0.0])
            gs.append((100 * v[0] / (v[1] + g_reg), float(fav is not None and pid != fav)))
        out.append(dict(gameId=r.gameId, season=r.season, day=r.day, home=r.team, away=r.team_a, reg_h=r.reg_h, reg_a=r.reg_a, won=r.won, ot=r.ot, total=r.goalsFor + r.goalsFor_a + (r.goalsFor == r.goalsFor_a),
                        xg=(H[0] - H[1]) - (A[0] - A[1]), xg5=(H[2] - H[3]) - (A[2] - A[3]), goals=(H[4] - H[5]) - (A[4] - A[5]), elo=elo[r.team] - elo[r.team_a], goalie_h=gs[0][0], goalie_a=gs[1][0],
                        backup_h=gs[0][1], backup_a=gs[1][1], att_h=H[0], att_a=A[0], def_h=H[1], def_a=A[1], gf_h=H[4], gf_a=A[4], ga_h=H[5], ga_a=A[5], st_h=H[6], st_a=A[6],
                        b2b_h=float(rest[0] == 1), b2b_a=float(rest[1] == 1), rest=float(rest[0] - rest[1]), playoffs=float(str(r.gameId)[4:6] == "03"), lg=lg[2]))
        if r.future:
            last[r.team] = last[r.team_a] = r.day
            continue
        # --- po meczu ---
        per = 3600 / max(r.iceTime, 3600)
        xh, xa = r.flurryScoreVenueAdjustedxGoalsFor * per, r.flurryScoreVenueAdjustedxGoalsFor_a * per
        i5 = 2880 / max(r.ice5 or 0, 1200) if r.ice5 == r.ice5 else 0
        f5, a5 = (r.xf5 or 0) * i5, (r.xa5 or 0) * i5
        sp = (r.xfp or 0) - (r.xak or 0) if r.xfp == r.xfp and r.xak == r.xak else 0.0
        for S, O, xf, x_a, f, a_, gf, ga, s in ((H, A, xh, xa, f5, a5, r.reg_h, r.reg_a, sp), (A, H, xa, xh, a5, f5, r.reg_a, r.reg_h, -sp)):
            S.append(None)
            new = [xf - lg[0] - O[1], x_a - lg[0] - O[0], f - lg[1] - O[3], a_ - lg[1] - O[2], gf - lg[2] - O[5], ga - lg[2] - O[4], s]; S[8] = new
        for S in (H, A):
            new = S.pop(); S[7] = S[7] * dt + 1; k = 1 / (S[7] + 8)
            for i in range(7): S[i] += k * (new[i] - S[i])
        lg[0] += 0.003 * ((xh + xa) / 2 - lg[0]); lg[1] += 0.003 * ((f5 + a5) / 2 - lg[1]) if i5 else 0; lg[2] += 0.003 * ((r.reg_h + r.reg_a) / 2 - lg[2])
        x = elo_k * ((np.clip(r.reg_h - r.reg_a, -3, 3) or (0.3 if r.won else -0.3)) - (elo[r.team] - elo[r.team_a] + 0.2)); elo[r.team] += x; elo[r.team_a] -= x
        for team in (r.team, r.team_a):
            last[team] = r.day; s = start.get((r.gameId, team))
            if s:
                v = G.setdefault(s[0], [0.0, 0.0]); v[0] = v[0] * dg + (s[1] - s[3]); v[1] = v[1] * dg + s[2]
                for k in main[team]: main[team][k] *= 0.93
                main[team][s[0]] += 1
    return pd.DataFrame(out)
