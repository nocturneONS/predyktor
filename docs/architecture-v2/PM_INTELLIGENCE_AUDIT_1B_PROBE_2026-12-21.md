# Etap 13 — 1B: wyniki sondy rynków predykcyjnych (19–21.12.2026)

Sonda `predyktor-pm-probe-staging` (staging, cron co 2 min, bez workers.dev, R2 `predyktor-pm-probe-staging`) działa od 19.12 ~10:08. Okres analizy: 19.12 09:00 – 21.12 16:40 UTC (42 godziny statystyk, 1 667 uruchomień). Liczone są **tylko transakcje przyrostowe** — pierwsza godzina (backfill z pierwszego pobrania: Kalshi 4 800, Polymarket 1 272 transakcje) jest pominięta. Dane bez adresów portfeli i bez profili traderów. Moduł tylko dla właściciela — wartości pieniężne pełnego raportu są w notatce projektu, nie w repozytorium.

Uwaga o reprezentatywności: to koniec sezonu (Challengery, ITF, WTA 125 Limoges; od 21.12 brak meczów tenisowych w ofercie). Wyniki opisują działanie sondy, nie docelową płynność w sezonie.

## Osiem wyników 1B

| # | Pytanie | Kalshi | Polymarket |
|---|---|---|---|
| 1 | Pokrycie meczów z naszej oferty (19–21.12, 15 meczów w Neon) | **11 z 15 (73%)** — rynki meczowe Challenger, WTA Challenger, ITF; 53 mecze z transakcjami, w tym 43 ITF spoza naszej oferty | **0 z 15** — 146 rynków tenisowych, wszystkie długoterminowe (np. zwycięzca Australian Open 2027), brak rynków na pojedyncze mecze |
| 2 | Liczba transakcji przyrostowych | 14 546 (maks. 4 419 w godzinie; jeden mecz Gulin – Tabacco: 4 391) | 352 (maks. 74 w godzinie) |
| 3 | Rozkład wielkości (wartość transakcji, USD) | <1: 5 576 · 1–10: 3 592 · 10–50: 3 090 · 50–100: 992 · 100–500: 1 054 · 500–1k: 160 · 1k–5k: 77 · 5k–10k: 4 · 10k–50k: 1 | <1: 46 · 1–10: 101 · 10–50: 170 · 50–100: 26 · 100–500: 9 · ≥500: 0 |
| 4 | Duże transakcje (próg „Whale moves” do ustalenia) | ≥ 1 000 USD: 82; ≥ 10 000 USD: 1 | brak ≥ 500 USD |
| 5 | Luki | 15 z 41 godzin bez transakcji — noce i brak meczów (od 21.12 rano brak rynków meczowych) | 13 z 41 godzin bez transakcji |
| 6 | Opóźnienie (odbiór − czas transakcji) | średnio **0,5 min**, maks. 1,9 min | średnio ~40 h, maks. ~25 dni — API zwraca też starsze, wcześniej niewidziane transakcje; do sygnałów w czasie rzeczywistym w obecnej metodzie nieprzydatne |
| 7 | Jakość pola strony (`side`) | **dokładna** (taker yes/no) | **przybliżona** (BUY/SELL bez taker/maker) |
| 8 | Limity i błędy | 429 przy odkrywaniu i odpytywaniu rynków (20 z ostatnich 50 błędów) | 429 przy `/v2/trades` (30 z ostatnich 50 błędów) |

Transakcje blokowe (`is_block`): 0 na obu platformach.

## Wnioski

- **Kalshi** daje to, czego potrzebuje Etap 13 dla meczów: pokrycie ~3/4 naszej oferty Challenger/WTA 125, transakcje w ciągu minuty, dokładną stronę transakcji i realne duże zlecenia (82 ≥ 1 000 USD w ~2 dni pod koniec sezonu). To kandydat na źródło sygnałów (duża stawka, klaster, jednostronny przepływ) dla właściciela.
- **Polymarket** w tenisie ma tylko rynki długoterminowe (zwycięzcy turniejów) — przydatne najwyżej jako tło przed Wielkimi Szlemami, nie jako sygnał meczowy. Obecny sposób odpytywania trafia w limit 429 i zwraca stare transakcje.
- Limity: oba API odpowiadają 429 przy obecnej częstotliwości (co 2 min dla wszystkich rynków).

## Decyzja

- **Sondę zostawiamy do startu sezonu i przez obserwację styczniową** (4 tygodnie lub ≥ 300 meczów) — koszt pomijalny (Workers Free, R2 ~9 MB).
- Do zrobienia przed obserwacją: Polymarket odpytywać rzadziej (np. co 10 min) i tylko rynki z transakcjami w ostatnich 24 h; Kalshi — odkrywanie rynków raz na 30 min zamiast co cykl; ewentualnie klucz Kalshi (WebSocket) — właściciel wpisuje go sam w Cloudflare.
- Kryteria sygnałów (progi „Whale moves” itd.) ustala właściciel po obserwacji styczniowej; do tego czasu brak sygnałów dla użytkowników.
