# OwlTips — metodologia Value (Etap 5)

Stan: **Value pozostaje wyłączone** (`ENABLE_VALUE_TIPS` nieustawione). Ten dokument ustala, jak sygnał Value ma być liczony, i jakie warunki muszą być spełnione, zanim zostanie pokazany lub sprzedany. Pomiar z 18.12.2026 pokazuje, że obecny model tych warunków nie spełnia.

## 1. Definicje

| Pojęcie | Definicja |
|---|---|
| Predykcja | `p_model` — prawdopodobieństwo wygranej z modelu ML (`src/prediction/engine.py`). |
| Prawdopodobieństwo rynkowe | `p_market = (1/kurs) / Σ(1/kurs)` dla obu stron tego samego rynku kanonicznego `TENNIS_MATCH_WINNER` (usunięta marża, metoda proporcjonalna). |
| Przewaga (edge) | `edge = p_model − p_market` (już liczona jako `edge_a`, `edge_b`). |
| Wartość oczekiwana | `EV = p_model × kurs − 1` dla konkretnego kursu, który użytkownik może zagrać. |
| Sygnał Value | Strona meczu, dla której `edge ≥ próg` **i** `EV ≥ próg EV` przy kursie referencyjnym, spełniająca warunki świeżości (pkt 2). |

Sygnał Value nie jest typem. Typ powstaje dopiero po publikacji przez redakcję (`published_tips`), z zamrożonym kursem.

## 2. Kurs referencyjny i świeżość

1. Źródło: katalog kanoniczny (`canonical_market_id = TENNIS_MATCH_WINNER`), tylko rynki z kompletnymi dwiema selekcjami.
2. Marża liczona z **jednego bukmachera** (pary kursów z tej samej oferty); nie łączymy najlepszych kursów z różnych firm przy usuwaniu marży.
3. `p_market` = mediana prawdopodobieństw bez marży u co najmniej **3 bukmacherów**; EV liczony dla najlepszego dostępnego kursu, z nazwą bukmachera.
4. Kurs starszy niż **30 min** przed pokazaniem albo mecz rozpoczynający się za mniej niż **15 min** — brak sygnału.
5. Kurs < 1,30 lub > 6,00 — brak sygnału (szum i rynki o niskiej płynności).

## 3. Warunki odblokowania (bramka)

Value może zostać włączone dopiero, gdy na próbie **poza treningiem** (out-of-sample, mecze po dacie treningu modelu) spełnione są wszystkie warunki:

| # | Warunek | Próg |
|---|---|---|
| G1 | Liczba rozliczonych meczów | ≥ 1000 |
| G2 | Log-loss modelu vs rynek bez marży | model ≤ rynek |
| G3 | Kalibracja (różnica przewidywanej i rzeczywistej częstości w koszykach 0,5–0,6 … 0,9–1,0) | ≤ 5 pkt proc. w każdym koszyku z ≥ 50 meczami |
| G4 | ROI sygnałów przy wybranym progu, kurs referencyjny z pkt 2 | > 0, a dolna granica 95% przedziału ufności (bootstrap) ≥ −2% |
| G5 | Wynik stabilny w czasie | ROI > 0 w co najmniej 2 z 3 kolejnych miesięcy |
| G6 | Akceptacja właściciela | pisemna, z raportem pomiaru |

Do czasu spełnienia G1–G6: brak sygnałów Value w produkcie, brak sformułowań typu „przewaga”, „value bet”, „okazja” w marketingu.

## 4. Pomiar z 18.12.2026 (produkcja, tylko odczyt)

Dane: `predictions` z rozstrzygniętym zwycięzcą (bez walkowerów), mecze 06–18.12.2026, **278 meczów**. Kurs: kurs zapisany przy predykcji (nie kurs zamknięcia).

| Miara | Model | Rynek bez marży |
|---|---|---|
| Trafność faworyta | 54,7% | 70,9% |
| Brier | 0,239 | 0,199 |
| Log-loss | 0,670 | 0,582 |

Kalibracja (faworyt danego źródła):

| Przewidywane | Model: mecze / rzeczywiste | Rynek: mecze / rzeczywiste |
|---|---|---|
| 0,50–0,60 | 134 / 44,0% (przew. 55,0%) | 86 / 62,8% (przew. 54,9%) |
| 0,60–0,70 | 91 / 58,2% (przew. 64,7%) | 89 / 65,2% (przew. 65,1%) |
| 0,70–0,80 | 41 / 75,6% (przew. 74,3%) | 54 / 75,9% (przew. 74,0%) |
| 0,80–0,90 | 8 / 62,5% | 45 / 91,1% |

Symulacja sygnału „zagraj stronę z większym edge, gdy edge > próg”, stawka 1 j.:

| Próg edge | Zakłady | Trafienia | Śr. kurs | ROI |
|---|---|---|---|---|
| > 0 | 278 | 38,8% | 3,04 | −10,2% |
| > 3 pkt | 240 | 37,1% | 3,19 | −8,2% |
| > 5 pkt | 216 | 36,6% | 3,21 | −10,2% |
| > 10 pkt | 162 | 32,1% | 3,49 | −14,2% |
| > 15 pkt | 124 | 29,8% | 3,75 | −13,6% |

**Wniosek:** model jest gorszy od rynku we wszystkich miarach i przeszacowuje swoje prawdopodobieństwa w przedziale 0,5–0,7. Im większa deklarowana przewaga, tym gorszy wynik — edge modelu wskazuje głównie miejsca, gdzie model się myli. Warunki G2–G4 nie są spełnione, próba (278) jest za mała dla G1. Value pozostaje wyłączone; obecnych wartości `edge_a`/`edge_b` nie należy pokazywać użytkownikom jako przewagi.

### 4.1 Czy model wnosi cokolwiek ponad rynek

Mieszanka w skali logitów `(1−w)·rynek + w·model` na tych samych 278 meczach:

| Waga modelu w | 0 (sam rynek) | 0,1 | 0,2 | 0,3 | 0,5 | 1 (sam model) |
|---|---|---|---|---|---|---|
| Log-loss | **0,582** | 0,583 | 0,586 | 0,590 | 0,604 | 0,670 |

Każdy dodatek modelu pogarsza wynik — obecny model nie niesie informacji, której nie ma w kursach. Sprawdzono też błąd zamiany stron: wszystkie wiersze mają stronę A = mniejsze ID zawodnika, korelacja modelu z rynkiem 0,575 (dodatnia), więc to nie jest błąd odwrócenia stron.

Skład próby: 254 mecze Challenger (model 55,5% vs rynek 72,0%), 13 WTA, 11 ATP. Model v2 (`ml_v2_predictions`, tydzień od 14.12) ma od 1 do 37 rozliczonych meczów na wersję — za mało, żeby go ocenić; monitoring dzienny trwa.

## 5. Co dalej

1. Pomiar co miesiąc (razem z backtestem Dropping Odds), ten sam skrypt SQL, wynik dopisywany do tego dokumentu.
2. Kierunki poprawy modelu (Etap 5, poza tym dokumentem): kalibracja (Platt / izotoniczna na danych out-of-sample), kurs rynkowy jako cecha lub model „rynek + korekta”, osobne modele ATP/WTA/Challenger.
3. Po zmianie modelu — nowa wersja `model_version` i pomiar od zera (bez łączenia z wynikami starej wersji).

## Załącznik — zapytanie pomiarowe

```sql
WITH s AS (
  SELECT model_probability_a pa, market_probability_a ma, odds_a::float oa, odds_b::float ob,
         edge_a, edge_b, winner_side w, (winner_side='A')::int ya
  FROM predictions
  WHERE winner_side IN ('A','B') AND odds_a > 1 AND odds_b > 1
    AND model_probability_a IS NOT NULL AND COALESCE(result_type,'regular') <> 'walkover'
)
SELECT count(*),
       avg(power(pa-ya,2)) AS brier_model, avg(power(ma-ya,2)) AS brier_market,
       avg(CASE WHEN (pa>=0.5)=(ya=1) THEN 1 ELSE 0 END) AS acc_model,
       avg(CASE WHEN (ma>=0.5)=(ya=1) THEN 1 ELSE 0 END) AS acc_market
FROM s;
```
