# ML v2 — prospektywny monitoring i rozliczanie

## Stan i izolacja

ML v2 pozostaje eksperymentalny i równoległy do ML v1. Obecne tabele `predictions`, `prediction_runs` i `settlement_checks` należą do istniejącego predyktora i mają inny kontrakt. ML v2 nie zapisuje do nich i nie zmienia ich schematu.

Migracja `db/migrations/20261210_ml_v2_monitoring.sql` tworzy osobny rejestr modeli, niezmienne snapshoty predykcji i niezmienne rozliczenia. Walidacja CI nie wykonuje migracji. Po scaleniu do `main` migrację można uruchomić wyłącznie ręcznie przez workflow `.github/workflows/database-schema-maintenance.yml`.

## Tabele

- `ml_v2_model_registry`: wersja, segment, SHA256 artefaktu, wersja schematu cech, hash datasetu, zakres treningu, kalibracja, metryki i status lifecycle.
- `ml_v2_predictions`: jedna predykcja na parę event/model. Zawiera czas predykcji, planowany start, kolejność A/B, prawdopodobieństwa, pełny snapshot cech i jego hash, hash datasetu oraz opcjonalny snapshot kursów.
- `ml_v2_prediction_settlements`: końcowy rezultat osobno od predykcji. Unikalny `prediction_id` zapobiega wielokrotnemu rozliczeniu.

Triggery blokują UPDATE i DELETE snapshotów predykcji oraz rozliczeń. Korekty danych źródłowych nie zmieniają tego, co model wiedział w chwili predykcji. Ponowny inference dla tego samego eventu i modelu jest idempotentny dzięki ograniczeniu UNIQUE(event_id, model_version).

## Kursy i ROI

Kursy są opcjonalne. Snapshot może zostać oznaczony jako `odds_are_verified_prematch=true` tylko wtedy, gdy zawiera oba kursy, dostawcę i timestamp wcześniejszy niż planowany start. Kursy bez wiarygodnego czasu obserwacji pozostają w JSON jako kontekst i nie mogą być użyte do ROI. Nie zakładamy, że obecne `tennis_event_odds_history` jest automatycznie źródłem kursu przedmeczowego — najpierw trzeba jednoznacznie połączyć zatwierdzony rynek i obie strony z eventem oraz zweryfikować timestamp.

## Rozliczanie

Tylko finalny, prawidłowy wynik regularnego meczu trafia do metryk jakości. Walkover, retirement, default, anulowanie lub wynik niejednoznaczny nie są porażką modelu: powinny dostać status `void` albo `excluded`, zgodnie z polityką rozliczeń. Nie należy rozliczać meczu, dopóki wynik nie jest potwierdzony. Predykcja pozostaje niezmienna niezależnie od późniejszego przesunięcia terminu czy korekty wyniku.

## Metryki tygodniowe

Widok `v_ml_v2_weekly_metrics` agreguje per tydzień, segment i wersję modelu:
- liczba prawidłowo rozliczonych spotkań,
- Log Loss,
- Brier Score,
- accuracy przy progu 50%,
- ECE z 10 koszyków kalibracji.

ROI nie jest częścią widoku. Można je dodać dopiero po potwierdzeniu kompletności i semantyki kursów przedmeczowych. Wtedy raport powinien liczyć wyłącznie zakłady, dla których snapshot kursu jest zweryfikowany jako sprzed startu.

## Artefakty modeli — obecne ograniczenie

Obecny artefakt `ml-v2-dataset-qa` jest artefaktem GitHub Actions z retencją 90 dni (po zmianie workflow). To wystarczy do pierwszego etapu testów i pobierania najnowszego udanego kandydata przez workflow inference, ale nie jest trwałym rejestrem modeli. Wersja modelu i SHA256 muszą być zapisane w `ml_v2_model_registry`. Przed długoterminowym uruchomieniem inference należy przenieść zatwierdzone artefakty do prywatnego, trwałego storage (np. prywatny R2 bucket), z kontrolą SHA256; nie używać publicznego bucketu snapshotów.

## Kolejność wdrożenia

1. Zmergować PR po review; ML v1 pozostaje bez zmian.
2. Ręcznie uruchomić workflow migracji po merge — dopiero wtedy powstaną tabele ML v2.
3. Dodać pipeline inference, który pobiera najnowszy udany artefakt, weryfikuje SHA256 i rejestruje wersje modeli jako `candidate`.
4. Dopiero potem uruchomić prospektywne predykcje na nadchodzących eventach; najpierw w trybie dry-run.
5. Dodać final-result settlement i raport tygodniowy.
6. Po zebraniu odpowiedniej próby porównywać modele; żadna promocja do ML v1 nie jest automatyczna.

Nie uruchamiać migracji ani inference na produkcji w ramach walidacji PR.
