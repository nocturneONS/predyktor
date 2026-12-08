# PREDYKTOR — produkcyjny pipeline

## Źródła danych i harmonogram

- NeonDB jest jedynym źródłem fixture'ów i kursów wykorzystywanym przez główny pipeline predykcyjny.
- Kanoniczne wydarzenia pochodzą z `tennis_events`; kursy i identyfikatory bukmacherów są odczytywane z `tennis_event_provider_ids`, `tennis_event_markets`, `tennis_event_outcomes` i `tennis_event_odds_history`.
- Główny GitHub Actions pipeline uruchamia się o 00:00 i 12:00 UTC oraz ręcznie.
- Cloudflare `predyktor-odds-orchestrator` nadal odpowiada za cykliczne zasilanie NeonDB danymi bukmacherów.
- Pipeline nie odpytuje MoviOdds ani BETFAN o fixture'y lub kursy i nie synchronizuje katalogu BETFAN.
- Archiwa historyczne CSV są nadal odświeżane z TennisMyLife. Nie są one źródłem fixture'ów ani kursów.
- Kontrola MTO pozostaje osobnym, pomocniczym źródłem informacji i nie wpływa na prawdopodobieństwo modelu.

## Reguły wyboru kursów

Dla każdego kanonicznego wydarzenia pipeline próbuje wybrać dokładnie jednego bukmachera w kolejności:

1. STS
2. eFortuna
3. Betclic

Jeśli bukmacher nie ma kompletnego, zatwierdzonego rynku głównego zwycięzcy meczu, pipeline przechodzi do następnego. Nie wolno łączyć kursu zawodnika A z jednego bukmachera z kursem zawodnika B z innego.

Do predykcji kwalifikuje się wyłącznie główny rynek `match_winner` z dokładnie dwoma outcome'ami:
- STS: market type `259`.
- eFortuna: market type `ufo:mtyp:0x-01`; warunkowy rynek zwrotu przy porażce 1:2 jest wykluczony.
- Betclic: zatwierdzony rynek `match_winner`, bez rynków warunkowych i pochodnych.

Oba outcome'y muszą być zatwierdzone, dostępne i mieć zapisany pierwszy snapshot kursu. Jeśli para jest niekompletna albo nie można jednoznacznie przypisać obu outcome'ów do kanonicznych zawodników, wydarzenie jest pomijane.

## First odds — niezmienne wejście do predykcji

- `first odds` oznacza pierwszy rekord dla outcome'u w `tennis_event_odds_history`.
- `current odds` oznacza bieżącą wartość w `tennis_event_outcomes.odds`.
- Model i porównanie model–rynek są obliczane tylko raz na kanoniczne wydarzenie, z użyciem dwóch `first odds` wybranego bukmachera.
- Predykcja jest identyfikowana przez `tennis_events.id` zapisywane jako `provider_match_id` przy `provider='tennis_events'`. Unikalność `provider, provider_match_id` zabezpiecza przed ponownym przeliczeniem.
- Po utworzeniu predykcji nie zmieniamy wybranego bukmachera, kursów otwarcia, prawdopodobieństwa modelu, prawdopodobieństwa rynku ani edge.
- Kolejne aktualizacje `current odds` nie uruchamiają modelu i nie nadpisują pierwszej predykcji. Mogą być odczytywane przez strategie i frontend.
- Wybrany bukmacher, ID rynku, ID obu outcome'ów, kursy otwarcia i czas pierwszego kompletnego zapisu są zachowywane w `predictions.source_payload`.

## Tożsamość zawodników i meczów w Odds ingestion

- STS jest pierwszym dostawcą w każdym cyklu orkiestratora. Jego pełne nazwy zawodników tworzą/aktualizują kanoniczne rekordy `tennis_players` i nazwy referencyjne meczów w `tennis_events`.
- Dostawcy są wykonywani sekwencyjnie: STS → eFortuna → LVBet → Superbet → BETFAN → Betclic. Następny provider startuje dopiero po zakończeniu poprzedniego Workera.
- Dopasowanie meczu wymaga tej samej daty kalendarzowej w strefie `Europe/Warsaw` oraz co najmniej jednej wspólnej pełnej frazy w nazwie każdego z dwóch zawodników.
- Fraza musi być pełnym słowem zawierającym co najmniej dwie litery; słowo zakończone kropką traktujemy jako skrót i odrzucamy (np. `C.`, `H.`, `Alc.`). Wielkość liter, diakrytyki i interpunkcja separatorów są normalizowane.
- Myślnik wewnątrz podwójnego nazwiska jest dozwolony: `Moutet-Carreno` może odpowiadać `Moutet Carreno`.
- Kolejność zawodników nie ma znaczenia. Obie nazwy muszą niezależnie pasować do dwóch różnych zawodników tego samego meczu.
- Nie wymagamy zgodności godziny rozpoczęcia ani nazwy turnieju. Te pola nie są kryteriami tożsamości meczu.
- Dopasowanie musi wskazać dokładnie jeden kanoniczny mecz. Brak wyniku lub więcej niż jeden kandydat oznacza pominięcie danego fixture i zapis diagnostyczny; nie może zatrzymać ingestu pozostałych poprawnych meczów tego bukmachera.
- Dopasowanie nie tworzy globalnych aliasów z krótkich nazw dostawcy. Potwierdzone powiązanie bukmachera zapisujemy w `tennis_event_provider_ids`; nazwy źródłowe pozostają w danych dostawcy.
- STS jest źródłem referencyjnym tylko dla katalogu kursowego. Nie zmieniamy identyfikatorów UUID ani historycznych powiązań bez kontrolowanej migracji.
- Challenger używa uniwersum zawodników ATP i modelu ATP; WTA 125 używa modelu WTA.

## Główny pipeline

1. Odświeżenie bieżących archiwów CSV TennisMyLife (ATP, WTA, Challenger, ATP Quali).
2. Budowa tabel cech z archiwum; pipeline nie trenuje ani nie nadpisuje modeli.
3. Odczyt wszystkich nadchodzących kanonicznych wydarzeń z NeonDB.
4. Wybór jednej kompletnej pary `first odds` według priorytetu STS → eFortuna → Betclic.
5. Ścisłe dopasowanie pełnych nazw zawodników do archiwów CSV.
6. Jednorazowe wygenerowanie predykcji ATP/WTA i zapis do NeonDB.
7. Kontrola MTO i przypisanie znaczników do aktywnych predykcji. MTO nie zmienia prawdopodobieństwa modelu.
8. Pobranie oficjalnych wyników WTA przez API oraz ATP Tour/Grand Slam i ATP Challenger z oficjalnych archiwów ATP.
9. Dopasowanie wyniku do istniejącej predykcji wymaga tej samej daty i dokładnej pary zawodników (kolejność nie ma znaczenia); turniej jest dodatkowym kontekstem ograniczającym kandydatów. Nie rozliczamy meczów LIVE ani wyników niejednoznacznych.
10. Zwykły, kompletny wynik końcowy otrzymuje status `settled`. Walkower i krecz są klasyfikowane osobno jako `void`; mecze przerwane, anulowane lub bez pełnego wyniku pozostają `unresolved`. Nie są wliczane do skuteczności modelu ani rynku.
11. Błąd źródła wyników nie zatrzymuje generowania predykcji. Pipeline zapisuje status częściowy i diagnostykę w `settlement_checks`.
12. Jeżeli aktywny turniej nie pojawił się jeszcze w archiwum ATP, jego mecze pozostają nierozliczone. Pipeline ponawia sprawdzanie w kolejnych uruchomieniach; nie próbuje zgadywać wyniku na podstawie bieżącego/live score.
13. Usunięcie nierozliczonych predykcji starszych niż 14 dni; klasyfikacje walkowerów/kreczów pozostają przez 30 dni. Prawidłowo rozliczone historyczne rekordy są zachowywane.
14. Wygenerowanie strategii. Hera może korzystać z aktualnego kursu zwycięzcy z tego samego bukmachera, który został zamrożony przy predykcji. Strategia nie przełącza bukmachera.
15. Przetworzenie strategii Zeus: zapis decyzji i opublikowanych selekcji po pierwszym odświeżeniu kursów u dostępnych bukmacherów.
16. Eksport danych predykcji, historycznych metryk i strategii do JSON.
16. Publikacja wygenerowanych danych do `predyktor-www`.

Plik `betfan-upcoming.json` pozostaje pustym plikiem zgodności w eksporcie statycznym. Aktualna lista fixture'ów i kursy są pobierane przez frontend z read-only Cloudflare Worker `predyktor-public-api`, który odczytuje NeonDB.

## Strategie

- Hades: Over 2.5 seta, EDGE od 5 pp do poniżej 15 pp.
- Zeus: modelowy faworyt 2:0, wyłącznie BO3, EDGE od 15 pp do poniżej 25 pp.
- Hera: zwycięstwo faworyta modelu, EDGE od 5 pp do poniżej 25 pp.
- Każda strategia wymaga rozbieżności faworyta modelu i rynku.
- Kurs strategii musi pochodzić z tego samego wydarzenia i bukmachera, który został wybrany dla `first odds`. Nie wykonujemy osobnego dopasowania wydarzenia do innego bukmachera.
- Predykcja ML i prawdopodobieństwo rynku nadal korzystają wyłącznie z głównego rynku zwycięzcy. Strategie mogą dodatkowo odczytać z tego samego `provider_link_id` zatwierdzony rynek `total_sets` lub `correct_score`; nie wpływa to na model ani jego prawdopodobieństwo.
- Jeśli wybrany bukmacher nie ma odpowiedniego rynku dodatkowego, dana strategia nie generuje typu. Nie podstawiamy za Hades/Zeus kursu zwycięzcy ani kursu z innego bukmachera.
- W chwili audytu produkcyjna baza zawierała dla STS/eFortuna głównie rynki zwycięzcy, więc dostępność Hades/Zeus zależy od dalszego zasilenia rynkami dodatkowymi.

## Sekrety

W prywatnym repozytorium `nocturneONS/predyktor`, Settings → Secrets and variables → Actions:
- `NEON_DATABASE_URL` — connection string Neon dla bazy produkcyjnej.
- `PREDYKTOR_WWW_TOKEN` — token z dostępem Contents: Read and write wyłącznie do `nocturneONS/predyktor-www`.

Sekretów dostawców kursów nie przekazujemy do głównego pipeline. Poświadczenia NeonDB pozostają wyłącznie po stronie backendu i Cloudflare Workerów.

## Czego pipeline nie robi

- Nie pobiera fixture'ów ani kursów z MoviOdds.
- Nie synchronizuje BETFAN ani nie dopasowuje wydarzeń BETFAN do predykcji.
- Nie przelicza istniejącej predykcji po zmianie `current odds`.
- Nie zapisuje stawek, progresji, bankrolla, ROI ani statystyk strategii.
- Nie publikuje connection stringa NeonDB do przeglądarki.

## Historyczne wyniki i retencja

W bazie mogą pozostać wyniki rozliczone przed wyłączeniem procesu settlement. Nie będą aktualizowane o nowe wyniki. Dashboardowe statystyki i historia wyników są więc historycznym snapshotem, a nie bieżącą oceną nowych predykcji.

Nierozliczone predykcje pozostają dostępne do ponownego sprawdzenia przez 14 dni, co pozwala nadrobić opóźnione wyniki lub awarię źródła. Rekordy walkowerów i kreczów są zachowywane przez 30 dni jako osobna klasyfikacja. Wcześniej rozliczone, prawidłowe wyniki historyczne pozostają w bazie.
