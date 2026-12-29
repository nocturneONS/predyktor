"""Zapasowe wyniki NBA i NHL do rozliczania typów (właściciel, 29.12.2026, 22:57).

Pierwsze jest API-Sports, bo ma wynik zaraz po meczu. Gdy go nie podało (29.12.2026 konto zostało zawieszone), brakujące mecze uzupełniamy z plików, które i tak odświeżamy po każdym pipeline: Kaggle (NBA) i MoneyPuck (NHL).
Mecz zapisany przez API-Sports zostaje bez zmian. Uruchom: python -m us.backup NBA|NHL
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta, timezone

import pandas as pd

from basketball.results import MISSING, MOVE, SETTLE

DAYS = 14
# Dzień jest według czasu wschodniego USA, a godziny źródła nie podają pewnie: przyjmujemy 19:00 (północ UTC). Dopasowanie do typu ma 12 godzin zapasu.
SAVE = """INSERT INTO public.us_results AS o (league, source_match_id, start_at, home, away, hs, "as", h60, a60, q1h, q1a, finish)
SELECT %s, x.id, x.start_at, x.home, x.away, x.hs, x.as_, x.h60, x.a60, x.q1h, x.q1a, x.finish FROM jsonb_to_recordset(%s::jsonb) AS x(id text, start_at timestamptz, home text, away text, hs int, as_ int, h60 int, a60 int, q1h int, q1a int, finish text)
WHERE NOT EXISTS (SELECT 1 FROM public.us_results r WHERE r.league = %s AND r.source_match_id <> x.id AND r.home = x.home AND r.away = x.away AND abs(extract(epoch FROM r.start_at - x.start_at)) < 43200)
ON CONFLICT (league, source_match_id) DO UPDATE SET hs = excluded.hs, "as" = excluded."as", h60 = excluded.h60, a60 = excluded.a60, q1h = excluded.q1h, q1a = excluded.q1a, finish = excluded.finish, fetched_at = now()
WHERE (o.hs, o."as", o.h60, o.a60, o.q1h, o.q1a, o.finish) IS DISTINCT FROM (excluded.hs, excluded."as", excluded.h60, excluded.a60, excluded.q1h, excluded.q1a, excluded.finish)"""


def row(day, home: str, away: str, hs: int, as_: int, finish: str, **more) -> dict:
    d = pd.Timestamp(day).date(); return dict(id=f"zapas-{d.isoformat()}-{home}-{away}", start_at=f"{(d + timedelta(days=1)).isoformat()}T00:00:00Z", home=home, away=away, hs=int(hs), as_=int(as_), finish=finish, **more)


def nba(since) -> list[dict]:
    from basketball.features import ARCHIVE
    from basketball.form import codes
    team = codes(ARCHIVE); out = []
    t = pd.concat([pd.read_csv(f) for f in sorted(ARCHIVE.glob("*team-games.csv.gz"))[-3:]]).drop_duplicates(["gameId", "teamId"]); t = t[pd.to_datetime(t["gameDate"]) >= since]
    for _, g in t.groupby("gameId"):
        h, a = g[g["home"] == 1], g[g["home"] == 0]
        if len(h) != 1 or len(a) != 1: continue
        h, a = h.iloc[0], a.iloc[0]; x, y = team.get(h["teamId"]), team.get(a["teamId"])
        if not x or not y or pd.isna(h["win"]) or pd.isna(h["teamScore"]) or pd.isna(a["teamScore"]) or h["teamScore"] == a["teamScore"]: continue
        ot = max(h["numMinutes"], a["numMinutes"]) > 240 or max(h["otAllPoints"] if pd.notna(h["otAllPoints"]) else 0, a["otAllPoints"] if pd.notna(a["otAllPoints"]) else 0) > 0
        q = (int(h["q1Points"]), int(a["q1Points"])) if pd.notna(h["q1Points"]) and pd.notna(a["q1Points"]) and h["q1Points"] + a["q1Points"] > 0 else (None, None)
        out.append(row(h["gameDate"], x, y, h["teamScore"], a["teamScore"], "AOT" if ot else "FT", h60=None, a60=None, q1h=q[0], q1a=q[1]))
    return out


def nhl(since) -> list[dict]:
    from hockey.features import load
    m, _ = load(); out = []
    for r in m[m["day"] >= since].itertuples():
        so = r.goalsFor == r.goalsFor_a  # karne: gol dla zwycięzcy, tak jak liczą bukmacherzy
        out.append(row(r.day, r.team, r.team_a, r.goalsFor + (so and r.won == 1), r.goalsFor_a + (so and r.won == 0), "AP" if so else "AOT" if r.ot else "FT", h60=int(r.reg_h), a60=int(r.reg_a), q1h=None, q1a=None))
    return out


def main(league: str) -> None:
    import psycopg
    name = league.lower(); rows = {"nba": nba, "nhl": nhl}[name](pd.Timestamp(datetime.now(timezone.utc).date()) - pd.Timedelta(days=DAYS))
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c, c.cursor() as cur:
        saved = cur.execute(SAVE, (name, json.dumps(rows, allow_nan=False), name)).rowcount; cur.execute(MOVE.format(name)); settled = cur.execute(SETTLE.format(name)).rowcount; missing = cur.execute(MISSING.format(name)).fetchall()
    print(f"{league}: mecze z {DAYS} dni {len(rows)}, uzupełnione z zapasu {saved}, mecze z typami rozliczone {settled}")
    if missing: print(f"::warning::{league}: bez wyniku {[f'{a}@{h}' for h, a in missing]}")


if __name__ == "__main__":
    main(sys.argv[1])
