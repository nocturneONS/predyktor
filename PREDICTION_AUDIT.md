# PREDYKTOR — audyt repozytorium
Data: 2026-11-24 · Audytowany HEAD: 828c1e885c3ad6a0c51479d8462f739dde760c83

## Zakres i stan
Archiwa w repo: ATP 2020–2026, WTA 2020–2026, Challenger 2020–2026, Qualify 2026. Modele: models/atp_model.pkl i models/wta_model.pkl. Kod: generator cech, silnik predykcji, interpretacja rynku, opcjonalny skrypt treningowy. Nie znaleziono automatycznego feedu nadchodzących meczów, dostawcy kursów ani osobnego snapshotu aktualnego rankingu. WTA Challenger/WTA 125 nie jest obecnie uwzględnione w mapowaniu.

## Ranking i punkty
Archiwa ATP/WTA mają pola winner_rank, winner_rank_points, loser_rank i loser_rank_points. Potwierdzono je w próbkach ATP 2020/2026 i WTA 2020/2026; są zgodne z legendą CSV dostarczoną w rozmowie. Generator przenosi je do a_rank_pre, b_rank_pre, a_rank_points_pre, b_rank_points_pre oraz wylicza różnice. Pola są wejściowymi cechami numerycznymi modelu.

Tak — obecny model potrzebuje tych pól, ponieważ jego schemat zawiera ranking i punkty. Nie należy ich usuwać bez przebudowy schematu i ponownego treningu. To cechy uzupełniające Elo, formę, nawierzchnię i H2H.

Ograniczenie: to nie jest ranking live. History replay używa ostatniej niepustej wartości z wcześniejszych meczów zawodnika. Może być nieaktualna. Repo nie ma tygodniowych snapshotów rankingu. Rekomendacja: dodać snapshoty ATP/WTA z datą obowiązywania, player ID, pozycją i punktami; dla meczu wybierać ostatni snapshot nie późniejszy niż data spotkania.

## Znalezione ryzyka
1. H2H trening–inferencja: silnik wyliczał 3 cechy H2H, ale generator nie zapisywał ich w wierszach treningowych. Trening imputował medianę (zwykle zero), a inferencja podawała realne H2H. W commicie 7ccd27f dodano H2H do generatora przed aktualizacją wyniku meczu.
2. Ranking może być stary, bo pochodzi z ostatniego znanego meczu, nie z tygodniowego snapshotu. Dodatkowo silnik zachowuje teraz ostatnie niepuste punkty, jeśli w późniejszym wierszu ich brakuje.
3. Brak feedu fixtures/odds: predict_match() przyjmuje dane i opcjonalne kursy, ale nie ma procesu ich automatycznego dostarczania.
4. market_interpretation.py jest regułową interpretacją prawdopodobieństw zwycięstwa, nie osobnym modelem exact score, handicapu ani sumy setów.
5. Nie wykonano testów, backtestu, obliczeń testowych ani treningu. Skuteczność, kalibracja i ROI pozostają niezweryfikowane.
6. WTA Challenger/WTA 125 nie jest obecnie mapowane do treningu.

## Dashboard
Dodano web/ jako statyczną stronę do prezentacji predykcji. Ładuje web/data/predictions.json i umożliwia import JSON/CSV. Pokazuje prawdopodobieństwo modelu, rynek no-vig, kursy, edge, sygnał i filtry. Domyślny plik jest pusty — brak automatycznego feedu, więc nie ma fikcyjnych wyników. Strona nie uruchamia Pythona i nie pobiera kursów.

Następne kroki: tygodniowe snapshoty rankingów; feed nadchodzących spotkań i kursów; proces zapisujący wyniki predict_match() do JSON; osobny chronologiczny backtest i ocena kalibracji/ROI.