"""Szybkie wyniki MLS z The Odds API (właściciel, 30.12.2026, 14:06). Wikipedia nie ma siatki wyników MLS, a football-data.co.uk odświeża się zwykle dwa razy w tygodniu.

Darmowy plan: 500 kredytów miesięcznie. Jedno zapytanie zwraca wszystkie mecze ligi z 3 ostatnich dni i kosztuje 2 kredyty. Pytamy raz dziennie, po południu czasu polskiego (mecze w USA kończą się nad ranem),
i tylko wtedy, gdy jakiś mecz z oferty czeka na wynik: najwyżej 62 kredyty na miesiąc, a poza sezonem zero. Trzy dni wstecz to zapas na nieudany przebieg.
Zapis: football_results, source = 'odds-api'. Gdy plik CSV poda inny wynik, liczy się plik (football.daily). Bez sekretu ODDS_API_KEY krok nic nie robi.
Regulamin (odczyt 30.12.2026) pozwala na użycie komercyjne i przechowywanie; zabrania odsprzedaży samych danych.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

LEAGUES = {"MLS": "soccer_usa_mls"}
URL = "https://api.the-odds-api.com/v4/sports/{}/scores/"
RESERVE = 20  # tyle kredytów zostawiamy na ręczne sprawdzenia
HOURS = range(9, 20)  # UTC; przebieg ok. 13:00 czasu polskiego
# Play-off: nie wiemy, czy wynik obejmuje dogrywkę, a zakłady są na 90 minut. Takie mecze rozlicza plik CSV albo admin.
PLAYOFFS = [("2027-05-09", "2027-06-30")]
WAITING = """SELECT count(*) FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
  WHERE m.league = %s AND p.hg IS NULL AND m.start_at BETWEEN now() - interval '3 days' AND now() - interval '135 minutes'"""
SAVE = """INSERT INTO public.football_results AS o (source, source_match_id, league, match_date, home, away, hg, ag) VALUES ('odds-api', %(id)s, %(league)s, %(date)s, %(home)s, %(away)s, %(hg)s, %(ag)s)
ON CONFLICT (source, source_match_id) DO UPDATE SET hg = excluded.hg, ag = excluded.ag, match_date = excluded.match_date, fetched_at = now() WHERE (o.hg, o.ag, o.match_date) IS DISTINCT FROM (excluded.hg, excluded.ag, excluded.match_date)"""


def rows(league: str, games: list[dict]) -> list[dict]:
    """Tylko zakończone mecze z wynikiem obu drużyn. Dzień według Londynu, tak jak w pliku CSV i w football.daily."""
    from zoneinfo import ZoneInfo
    out = []
    for g in games:
        goals = {s.get("name"): str(s.get("score") or "") for s in g.get("scores") or []}; h, a = goals.get(g["home_team"], ""), goals.get(g["away_team"], "")
        if g.get("completed") is not True or not h.isdigit() or not a.isdigit(): continue
        day = datetime.fromisoformat(g["commence_time"].replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/London")).date().isoformat()
        if any(x <= day <= y for x, y in PLAYOFFS): continue
        out.append(dict(id=str(g["id"]), league=league, date=day, home=g["home_team"], away=g["away_team"], hg=int(h), ag=int(a)))
    return out


def main(now: datetime | None = None) -> None:
    key = os.environ.get("ODDS_API_KEY")
    if not key: print("::notice::Brak sekretu ODDS_API_KEY: szybkie wyniki MLS wyłączone, zostaje plik football-data.co.uk."); return
    if (now or datetime.now(timezone.utc)).hour not in HOURS: print("The Odds API: pytamy tylko raz dziennie, w przebiegu ok. 13:00."); return
    import psycopg
    import requests
    dsn = os.environ["NEON_DATABASE_URL"]
    for league, sport in LEAGUES.items():
        with psycopg.connect(dsn, connect_timeout=30) as c: waiting = c.execute(WAITING, (league,)).fetchone()[0]
        if not waiting: print(f"{league}: żaden mecz nie czeka na wynik, bez zapytania"); continue
        # Adres zawiera klucz, więc treści błędu nie wypisujemy: logi są publiczne.
        try: r = requests.get(URL.format(sport), params={"apiKey": key, "daysFrom": 3}, timeout=30)
        except requests.RequestException as e: print(f"::warning::The Odds API: brak odpowiedzi ({type(e).__name__})"); return
        left = r.headers.get("x-requests-remaining")
        if r.status_code != 200: print(f"::warning::The Odds API: kod {r.status_code}, zostało kredytów {left}"); return
        save = rows(league, r.json())
        with psycopg.connect(dsn, connect_timeout=30) as c, c.cursor() as cur:
            if save: cur.executemany(SAVE, save)
        print(f"{league}: zakończone mecze {len(save)}, zostało kredytów {left}")
        if left and left.replace(".", "").isdigit() and float(left) < RESERVE: print(f"::warning::The Odds API: zostało tylko {left} kredytów do końca miesiąca"); return


if __name__ == "__main__":
    main()
