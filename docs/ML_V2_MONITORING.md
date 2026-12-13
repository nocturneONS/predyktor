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

## Rozpoznanie istniejącej bazy (10.12.2026)

- Istniejące `predictions` (158 rekordów), `prediction_runs` (136) i `settlement_checks` są częścią obecnego pipeline'u; ML v2 pozostaje od nich odseparowany.
- `tennis_events` zawiera 18 nadchodzących eventów w chwili audytu. Są już kanoniczne UUID zawodników i mapowania providerów, więc można oprzeć zapis predykcji na `event_id`, a nie na nazwach z feedu.
- W `tennis_event_odds_history` znaleziono zatwierdzone rynki `match_winner` z dwoma wybranymi outcome'ami i timestampami `observed_at` wcześniejszymi od planowanego startu dla obecnych nadchodzących eventów u kilku providerów. To dobry kandydat na snapshot kursów przedmeczowych, ale przed użyciem do ROI trzeba jeszcze potwierdzić mapowanie outcome -> kanoniczny zawodnik A/B i rozstrzygnąć duplikaty rynków (np. różne reguły zwrotu).
- W bieżących 18 eventach `tennis_events.surface` jest puste. Inference musi uzupełnić nawierzchnię z wiarygodnego kalendarza turniejów albo jawnie pozostawić cechy surface jako brakujące; nie wolno zgadywać.
- Obecny builder historycznych cech operuje na archiwalnych identyfikatorach zawodników. Przed inference trzeba jawnie zmapować UUID z `tennis_players` na archiwalne ID przez zatwierdzone `tennis_player_provider_ids` / aliasy. Brak jednoznacznego mapowania ma skutkować pominięciem eventu, nie fuzzy match.

## Artefakty modeli — obecne ograniczenie

Obecny artefakt `ml-v2-dataset-qa` jest artefaktem GitHub Actions z retencją 90 dni (po zmianie workflow). Kandydat forward jest po zamrożeniu historycznego holdoutu refitowany na wszystkich eligible wynikach do bieżącej daty; temperatura pozostaje skalibrowana na 2024. To wystarczy do pierwszego etapu testów i pobierania najnowszego udanego kandydata przez workflow inference, ale nie jest trwałym rejestrem modeli. Wersja modelu i SHA256 muszą być zapisane w `ml_v2_model_registry`. Przed długoterminowym uruchomieniem inference należy przenieść zatwierdzone artefakty do prywatnego, trwałego storage (np. prywatny R2 bucket), z kontrolą SHA256; nie używać publicznego bucketu snapshotów.

## Kolejność wdrożenia

1. Zmergować PR po review; ML v1 pozostaje bez zmian.
2. Ręcznie uruchomić workflow migracji po merge — dopiero wtedy powstaną tabele ML v2.
3. Dodać pipeline inference, który pobiera najnowszy udany artefakt, weryfikuje SHA256 i rejestruje wersje modeli jako `candidate`.
4. Dopiero potem uruchomić prospektywne predykcje na nadchodzących eventach; najpierw w trybie dry-run.
5. Dodać final-result settlement i raport tygodniowy.
6. Po zebraniu odpowiedniej próby porównywać modele; żadna promocja do ML v1 nie jest automatyczna.

Nie uruchamiać migracji ani inference na produkcji w ramach walidacji PR.

## Porównanie ML v1 vs ML v2 — monitoring dzienny

- Rejestr modeli rozróżnia rodziny `ml_v1` i `ml_v2`. Istniejący model jest kopiowany z `public.predictions` jako niezmienny baseline; oryginalna tabela v1 nie jest modyfikowana.
- Kolektor `src.prediction_v2.monitoring` zapisuje maksymalnie jeden snapshot każdej rodziny modelu na wydarzenie. Zmiana wersji kandydata ML v2 nie nadpisuje wcześniejszej predykcji dla tego samego meczu.
- Stara predykcja jest mapowana na kanoniczną kolejność A/B wyłącznie przez zgodne archiwalne ID lub dokładną nazwę pełną. Konflikt orientacji lub brak jednoznacznego mapowania oznacza pominięcie.
- Rozliczenie z istniejącego pipeline'u jest kopiowane do obu snapshotów tylko dla potwierdzonego wyniku regularnego. Walkovery, krecz, walkout, anulowania i niejednoznaczne wyniki nie obniżają skuteczności żadnego modelu.
- Widok `v_ml_v2_daily_comparison` uwzględnia wyłącznie mecze, dla których istnieją predykcje obu rodzin i to samo rozliczenie. Dzień meczu liczony jest w strefie `Europe/Warsaw`.
- API administratora `GET /admin/model-monitoring?segment=ALL|ATP|CHALLENGER|WTA` udostępnia dzienne metryki. Zakładka „Monitoring modeli” pokazuje wspólny wykres Accuracy / Log Loss / Brier Score i tabelę dzień po dniu.
- Workflow `.github/workflows/ml-v2-monitoring.yml` jest zaplanowany raz dziennie. Zapisy są domyślnie wyłączone: harmonogram wymaga zmiennej repozytorium `ML_V2_MONITORING_ENABLED=true`, a ręczne uruchomienie wymaga zaznaczenia `enable_writes=true`. Skrypt dodatkowo wymaga `PREDYKTOR_ENABLE_ML_V2_MONITORING_WRITES=true`.
- Brak migracji powoduje bezpieczne zakończenie bez zapisów. Migracja nadal jest uruchamiana wyłącznie ręcznie przez workflow schema-maintenance.

### Interpretacja

- Accuracy pokazuje odsetek trafnych wskazań przy progu 50%.
- Log Loss i Brier Score mierzą jakość prawdopodobieństw; niższy wynik jest lepszy.
- Wszystkie porównania są sparowane na tych samych meczach. Liczba wspólnych spotkań jest widoczna w panelu.
- ROI pozostaje poza dashboardem, dopóki kursy i reguły rozliczeń nie zostaną zatwierdzone jako kompletne.

## Rewalidacja po naprawie tożsamości archiwalnych (13.12.2026)

- W produkcyjnym rejestrze wykonano audytowane scalenie 12 dokładnych kolizji między `predyktor_archive` i `predyktor_archive:atp`. Każde scalenie ma osobny wpis w `tennis_player_identity_merges`; żadne aktywne zależności nie wskazują już na scalone UUID.
- Jedyną niezgodnością faktograficzną jest kraj dla archive ID `B0V0` (UKR vs UZB). Obie wartości pozostają zachowane w audycie, a survivor nie otrzymał automatycznie nadpisanego kraju.
- Po tej zmianie należy ponownie zbudować dataset i wykonać inference w trybie dry-run. Wynik ma być porównany z poprzednim raportem, ze szczególną uwagą na ranking, historię zawodników, mapowanie kolejności A/B, nawierzchnię oraz liczbę predykcji cold-start wyłączonych z rekomendacji.
- Rewalidacja nie zapisuje predykcji do tabel produkcyjnych, nie uruchamia settlementu i nie tworzy kuponów. Wyniki EV z bieżących kursów nie są traktowane jako zweryfikowany ROI.
