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

## Dataset i cechy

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
- Wiersze bez wyniku (nadchodzące fixtures) mogą otrzymać cechy, ale nigdy nie aktualizują historii, Elo ani H2H.
- `winner_odds` i `loser_odds` nie są wykorzystywane. ROI nie jest raportowane bez wiarygodnych kursów przedmeczowych.
- Walkowery, retirement, default i inne niepełne wyniki są wykluczane z treningu.

## Cechy

- Elo ogólne i surface Elo.
- Forma z ostatnich 5/10/20 meczów oraz bilans na nawierzchni.
- H2H sprzed meczu.
- Ranking i punkty rankingowe, gdy źródło je udostępnia.
- Odpoczynek, mecze z ostatnich 7 i 30 dni.
- Średnie statystyki z ostatnich 10 zakończonych spotkań.
- Brakujące wartości pozostają brakami; model uzupełnia je medianą wyuczoną wyłącznie na zbiorze treningowym.

## Historyczny backtest i kandydat forward

Workflow `.github/workflows/ml-v2-validation.yml`:
1. instaluje zależności ML,
2. uruchamia testy jednostkowe,
3. buduje dataset i cechy z NeonDB,
4. trenuje osobne kandydaty ATP, Challenger i WTA,
5. zapisuje metryki i artefakty GitHub Actions.

Historyczna ocena jest stała i chronologiczna:
- train: do 2023-12-31,
- calibration: rok 2024,
- untouched test: od 2025-01-01.

Temperatura kalibracji jest dobierana wyłącznie na 2024. Wyniki testowe są liczone na 2025–2026 przy modelu fitowanym do końca 2023. Po zamrożeniu tych metryk kandydat forward jest trenowany ponownie na wszystkich eligible wynikach do bieżącej daty (w tym 2025–2026). To nie zmienia historycznego backtestu; artefakt inference jest świeższy niż model użyty do oceny holdoutu. Temperatura pozostaje wyznaczona na 2024 i będzie monitorowana prospektywnie.

Metryki: Log Loss, Brier Score, accuracy przy progu 0.5 i ECE / wykres kalibracji. ROI nie jest raportowane bez wiarygodnych kursów przedmeczowych.

## Inference — tryb dry-run

`python -m src.prediction_v2.inference --artifact-dir training/ml_v2/models --max-days 7`

- Łączy się z NeonDB w trybie read-only.
- Pobiera nadchodzące kanoniczne eventy; dla obu zawodników wymaga zaufanego ID archiwalnego z `predyktor_archive` albo jednoznacznego, dokładnego dopasowania nazwy do lokalnego archiwum / zatwierdzonych aliasów NeonDB.
- Brak provider ID uruchamia dokładne dopasowanie znormalizowanej pełnej nazwy lub pełnego zestawu tokenów w innej kolejności do archiwum; musi istnieć dokładnie jeden ID. Konflikt provider ID z jednoznacznym dopasowaniem nazwy i przypadki niejednoznaczne są pomijane. Inicjały i fuzzy matching są zabronione.
- Używa surface z eventu i payloadów providerów. Jeśli go brakuje, korzysta z `v_tennis_event_calendar_mapping` i `tennis_tournament_calendar`, ale tylko gdy event jest przypisany do konkretnej edycji turnieju i wszystkie dopasowane aliasy providerów są zatwierdzone. Konflikty między źródłami pozostają null; historyczny exact-name fallback jest dopiero ostatnią możliwością.
- Zapisuje CSV predykcji i raport skipów. Nie zapisuje nic do NeonDB. W CI korzysta z `unified_matches.csv` utworzonego wcześniej przez ten sam workflow.
- Model A/B odpowiada dokładnie kolejności zawodników w kanonicznym evencie.

## Artefakty i bezpieczeństwo

Artefakt `ml-v2-dataset-qa` zawiera CSV, raporty i modele joblib; retencja 90 dni jest rozwiązaniem tymczasowym. Model registry i snapshoty predykcji wymagają osobnej migracji ML v2, która nie została wykonana. Nic nie jest wdrażane do produkcji i nic nie nadpisuje ML v1.

## Dry-run na aktualnych eventach Neon (10.12.2026)

Ostatni pełny przebieg inference (GitHub Actions run `48596960572`) wykonał zapytanie read-only do eventów zaplanowanych w horyzoncie 7 dni:
- 18 eventów pobranych z `tennis_events`,
- 17 predykcji wygenerowanych (ATP i Challenger),
- 1 event pominięty: Felipe De Dios — brak jednoznacznego archiwalnego ID; nie został dopasowany na siłę,
- 0 zapisów do NeonDB,
- 17/17 eventów w kolejnym odczycie ma już przypisanie do edycji w `v_tennis_event_calendar_mapping`, z zatwierdzonymi aliasami i nawierzchnią w kalendarzu. Dla tego horyzontu mapowanie obejmuje: La Paz — Clay (4), Rio de Janeiro — Clay (3), Nonthaburi 3 — Hard (3), Monastir 3 — Hard (2), Trnava 2 — Hard (2), Copenhagen — Hard (1), Next Gen ATP Finals — Hard (2). Kod inference został rozszerzony o tę ścieżkę; walidacja GitHub Actions po zmianie jest w toku.

Poprzedni przebieg i artefakt: run `48596960572`, artifact `ml-v2-dataset-qa`. Aktualizacja resolvera powierzchni: commit `2a366fbd2d0789d6d61783169a48776262ebfbf5`; testy: commit `8b110df6c06c1ca5048fc8a80606e4bdbf61b79c`. Ten dry-run jest testem technicznym, nie rekomendacją zakładów ani oceną ROI.
