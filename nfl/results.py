"""Wyniki NFL do rozliczania typów (właściciel, 29.12.2026, 20:15). Źródło: nflverse (CC BY 4.0), ten sam plik co tabela w Rankingach.

Wynik końcowy liczy się z dogrywką. Remis po dogrywce jest możliwy: handicap i suma rozliczają się same, typ na zwycięzcę zostawiamy adminowi, bo zasady firm się różnią.
"""
from __future__ import annotations

import csv
import io
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from basketball.results import MISSING, MOVE, SETTLE
from standings.nfl import CONF, MOVED, download

ET = ZoneInfo("America/New_York")
SAVE = """INSERT INTO public.us_results AS o (league, source_match_id, start_at, home, away, hs, "as", finish) VALUES ('nfl', %(id)s, %(start)s, %(home)s, %(away)s, %(hs)s, %(as)s, %(finish)s)
ON CONFLICT (league, source_match_id) DO UPDATE SET start_at = excluded.start_at, hs = excluded.hs, "as" = excluded."as", finish = excluded.finish, fetched_at = now()
WHERE (o.start_at, o.hs, o."as", o.finish) IS DISTINCT FROM (excluded.start_at, excluded.hs, excluded."as", excluded.finish)"""


def finished(text: str, now: datetime, days: int = 21) -> list[dict]:
    """Zakończone mecze z ostatnich tygodni, także play-off. Trwający mecz ma pustą kolumnę result."""
    out = []
    for r in csv.DictReader(io.StringIO(text)):
        if r["result"].strip() in ("", "NA") or not (r["home_score"].isdigit() and r["away_score"].isdigit()): continue
        start = datetime.fromisoformat(f"{r['gameday']}T{r['gametime'] or '13:00'}").replace(tzinfo=ET).astimezone(timezone.utc)
        h, a = (MOVED.get(r[k], r[k]) for k in ("home_team", "away_team"))
        if not now - timedelta(days=days) < start < now or h not in CONF or a not in CONF: continue
        out.append({"id": r["game_id"], "start": start, "home": h, "away": a, "hs": int(r["home_score"]), "as": int(r["away_score"]), "finish": "AOT" if r["overtime"] == "1" else "FT"})
    return out


def main():
    import psycopg
    rows = finished(download(), datetime.now(timezone.utc))
    with psycopg.connect(os.environ["NEON_DATABASE_URL"]) as c, c.cursor() as cur:
        if rows: cur.executemany(SAVE, rows)
        cur.execute(MOVE.format("nfl"))
        settled = cur.execute(SETTLE.format("nfl").replace("'api-sports'", "'nflverse'")).rowcount
        missing = cur.execute(MISSING.format("nfl")).fetchall()
    print(f"NFL: zakończone mecze z 3 tygodni {len(rows)}, mecze z typami rozliczone {settled}")
    if missing: print(f"::warning::NFL: bez wyniku {[f'{a}@{h}' for h, a in missing]}")


if __name__ == "__main__":
    main()
