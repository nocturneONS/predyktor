"""Wyniki piłki z Wikipedii, zanim poda je football-data.co.uk (właściciel, 29.12.2026, 23:58; konto API-Sports zawieszone).

Te same artykuły sezonu i ta sama kontrola co w rankingach (standings.build.fresh_games): gdy wyniki nie zgadzają się z archiwum albo jakiejś drużyny nie rozpoznajemy, ligę pomijamy.
Wikipedia podaje wynik bez daty, więc dzień bierzemy z oferty bukmacherów, a gdy meczu w niej nie ma, z terminarza football-data.co.uk. Mecz bez pewnego dnia pomijamy.
Zapis: football_results, source = 'wikipedia'. Gdy plik CSV poda mecz, liczy się już tylko on (football.results.merge).
"""
from __future__ import annotations

import os
from datetime import date, datetime, timezone

from football.data import LEAGUES

# Mecz trwa niecałe dwie godziny; wcześniejszy wynik mógłby być wpisany w trakcie gry.
OFFERED = """SELECT m.league, p.home_team, p.away_team, (max(m.start_at) AT TIME ZONE 'Europe/London')::date, max(m.start_at) < now() - interval '135 minutes'
  FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id) WHERE m.start_at BETWEEN now() - interval '30 days' AND now() + interval '2 days' GROUP BY 1, 2, 3"""
SAVE = """INSERT INTO public.football_results AS o (source, source_match_id, league, match_date, home, away, hg, ag) VALUES ('wikipedia', %(id)s, %(league)s, %(date)s, %(home)s, %(away)s, %(hg)s, %(ag)s)
ON CONFLICT (source, source_match_id) DO UPDATE SET hg = excluded.hg, ag = excluded.ag, match_date = excluded.match_date, fetched_at = now()
WHERE (o.hg, o.ag, o.match_date) IS DISTINCT FROM (excluded.hg, excluded.ag, excluded.match_date)"""


def rows(code: str, season: int, fresh: list[tuple], offered: dict[tuple, tuple[date, bool]], today: date) -> list[dict]:
    """fresh: (dzień, gospodarz, gość, gole, gole, czy dzień jest pewny). offered: (liga, gospodarz, gość) -> (dzień, czy mecz na pewno się skończył)."""
    out = []
    for d, h, a, x, y, sure in fresh:
        day, over = offered.get((code, h, a), (d if sure else None, d < today))
        if day is None or not over: continue
        out.append(dict(id=f"{season}-{code}-{h}-{a}-{day.isoformat()}".replace(" ", "_"), league=code, date=day.isoformat(), home=h, away=a, hg=x, ag=y))
    return out


def main() -> None:
    import psycopg

    from standings import build
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c: offered = {(r[0], r[1], r[2]): (r[3], r[4]) for r in c.execute(OFFERED).fetchall()}
    today, coming = datetime.now(timezone.utc).date(), build.fixtures(); y, save = build.season_start(today), []
    for key, (code, folder, _, _, article, _) in build.FOOTBALL.items():
        if code not in LEAGUES: continue
        try:
            games = [(datetime.strptime(r["Date"].strip(), "%d/%m/%Y").date(), r["HomeTeam"].strip(), r["AwayTeam"].strip(), int(r["FTHG"]), int(r["FTAG"])) for r in build.rows_of(build.ARCH / "Football" / folder / f"{y}_{y + 1}.csv") if (r["FTHG"] or "").strip()]
            page = build.wiki(article.format(y=f"{y}–{str(y + 1)[2:]}"))[4]; fresh, _ = build.fresh_games(code, page, games, coming, today); save += rows(code, y, fresh, offered, today)
        except Exception as e: print(f"::warning::{key}: wyniki z Wikipedii pominięte ({type(e).__name__}: {str(e)[:120]})")  # jedna liga nie zatrzymuje pozostałych
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c, c.cursor() as cur:
        if save: cur.executemany(SAVE, save)
    print(f"Wikipedia, piłka: nowe mecze {len(save)}, w ligach {len({r['league'] for r in save})}")


if __name__ == "__main__":
    main()
