# PREDYKTOR ML v2 — dataset, cechy i walidacja

## Zakres i izolacja

ML v2 działa równolegle do ML v1. Nie zmienia produkcyjnego inference ani artefaktów v1. Workflow tworzy tylko kandydatów; ich promocja wymaga osobnej decyzji po ocenie wyników.

## Tożsamość zawodników

- Kanonicznym źródłem profili jest NeonDB: `tennis_players`.
- Resolver ML v2 odczytuje potwierdzone wpisy `tennis_player_aliases` oraz identyfikatory archiwalne z `tennis_player_provider_ids`.
- Dane archiwalne są rozdzielone na ATP (w tym Challenger i kwalifikacje) oraz WTA.
- Dokładna nazwa i pełny zestaw tokenów w innej kolejności mogą być rozstrzygnięte automatycznie tylko wtedy, gdy wskazują jeden identyfikator.
- Inicjały i skróty nie są automatycznie linkowane. Generowane są sugestie na podstawie oficjalnego snapshotu rankingu i historycznego ID; sugestie wymagają weryfikacji.
- Konflikty pozostają w rejected rows / identity suggestions. Nie tworzymy aliasów potwierdzonych na podstawie samego podobieństwa.

## Dataset

Uruchomienie: `python run_ml_v2_dataset.py`

Pliki wynikowe w `training/ml_v2/`:
- `unified_matches.csv` — legacy + nowe archiwa, wspólny format.
- `rejected_rows.csv` — odrzucone rekordy z powodem i nazwami uczestników.
- `identity_suggestions.csv` — kandydaci do weryfikacji, nigdy automatycznie nieakceptowani.
- `qa_report.json` — liczebności i podsumowanie normalizacji.
- `features.csv` — cechy historyczne wyliczone chronologicznie.
- `feature_report.json` — QA feature buildera.

Gdy ustawiony jest `NEON_DATABASE_URL`, runner używa połączenia read-only do pobrania aliasów i provider IDs. Bez zmiennej środowiskowej korzysta z lokalnych archiwów i zatwierdzonego pliku aliasów.

## Zasady leakage

- Mecze są grupowane po dacie kalendarzowej. Wszystkie mecze danego dnia korzystają z identycznego snapshotu historii sprzed tego dnia.
- Wyniki, H2H, Elo, rolling form, rest i obciążenie aktualizują się dopiero po zamknięciu całej daty.
- Elo jest aktualizowane wsadowo z ratingów sprzed dnia, więc kolejność wierszy w pliku nie zmienia ratingu na kolejny dzień.
- Statystyki meczu są przechowywane jako post-match. Mogą aktualizować historię po meczu, ale nigdy nie są cechami tego samego spotkania.
- `winner_odds` i `loser_odds` nie są wykorzystywane. W dataset v2 nie ma obecnie potwierdzonych przedmeczowych kursów z timestampem, więc ROI nie jest liczone.
- Walkowery, retirement, default i inne niepełne wyniki są wykluczane z treningu.

## Cechy

- Elo ogólne i surface Elo.
- Forma z ostatnich 5/10/20 meczów oraz bilans na nawierzchni.
- H2H sprzed meczu.
- Ranking i punkty rankingowe, gdy źródło je udostępnia.
- Odpoczynek, mecze z ostatnich 7 i 30 dni.
- Średnie statystyki z ostatnich 10 zakończonych spotkań (asy, podwójne błędy, punkty serwisowe, pierwsze podanie, break points i wybrane metryki).
- Brakujące wartości pozostają brakami; model uzupełnia je medianą wyuczoną wyłącznie na zbiorze treningowym.

## Historyczny backtest

Workflow `.github/workflows/ml-v2-validation.yml`:
1. instaluje zależności ML,
2. uruchamia testy jednostkowe,
3. buduje dataset i cechy z NeonDB,
4. trenuje osobne kandydaty ATP, Challenger i WTA,
5. zapisuje metryki i artefakty GitHub Actions.

Podział chronologiczny:
- train: do 2023-12-31,
- calibration: rok 2024,
- untouched test: od 2025-01-01.

Temperatura kalibracji jest dobierana wyłącznie na 2024. Wyniki testowe są liczone na 2025–2026. Po ewaluacji kandydat forward jest trenowany na danych do końca 2024; test nie jest używany do fitowania.

Metryki: Log Loss, Brier Score, accuracy przy progu 0.5 i ECE / wykres kalibracji. ROI nie jest raportowane bez wiarygodnych kursów przedmeczowych.

## Uruchamianie i artefakty

GitHub Actions workflow: `.github/workflows/ml-v2-validation.yml`.

- Push / PR uruchamia testy.
- Gdy skonfigurowany jest sekret `NEON_DATABASE_URL`, workflow buduje pełny dataset, cechy i modele kandydackie.
- Artefakt `ml-v2-dataset-qa` zawiera CSV, raporty, modele joblib i historyczne predykcje testowe.
- Nic nie jest wdrażane do produkcji i nic nie nadpisuje ML v1.
