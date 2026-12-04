# PREDYKTOR — produkcyjny pipeline

## Architektura

- NeonDB jest źródłem prawdy dla predykcji, kursów BETFAN oraz kursów eFortuna/LVBet wraz z historią zmian.
- Główny GitHub Actions pipeline uruchamia się co 12 godzin (00:00 i 12:00 UTC) oraz ręcznie.
- Cloudflare `predyktor-odds-orchestrator` nadal odpowiada za cykliczne pobieranie kursów od providerów.
- Osobny scheduler settlement/postprocess został wycofany. Nie ma już drugiego crona do rozliczania predykcji, aktualizacji strategii ani wymuszania buildów Pages.
- Publiczny dashboard znajduje się w repozytorium https://github.com/nocturneONS/predyktor-www.
- Pipeline publikuje do publicznego repozytorium pliki predykcji, historyczne metryki oraz wygenerowane typy. Nie publikuje kursów eFortuna i LVBet jako statycznych JSON-ów.
- Frontend pobiera aktualne kursy i historię eFortuna/LVBet przez read-only Cloudflare Worker `predyktor-public-api`. Worker łączy się z NeonDB po stronie serwera; connection string nie trafia do przeglądarki.
- Modele ATP/WTA są zamrożonymi artefaktami z katalogu models/. Pipeline nie trenuje ani nie nadpisuje modeli.

## Sekrety

W prywatnym repozytorium `nocturneONS/predyktor`, Settings → Secrets and variables → Actions:
- `NEON_DATABASE_URL` — connection string Neon dla bazy produkcyjnej.
- `MOVIODDS_API_KEY` — klucz do pobierania prematch odds z MoviOdds.
- `PREDYKTOR_WWW_TOKEN` — token z dostępem Contents: Read and write wyłącznie do `nocturneONS/predyktor-www`.
- `CLOUDFLARE_API_TOKEN` — token używany przez workflow wdrażający public API Worker.

Sekret `NEON_DATABASE_URL` jest również przekazywany jako secret Workerowi Cloudflare. Nie umieszczamy go w kodzie ani w publicznym repozytorium.

## Główny pipeline

1. Odświeżenie bieżących archiwów CSV TennisMyLife (ATP, WTA, Challenger, ATP Quali).
2. Budowa tabel cech z archiwum; pipeline nie trenuje modeli.
3. Pobranie prematch odds z MoviOdds i wygenerowanie predykcji.
4. Synchronizacja katalogu BETFAN i kursów dla wybranych predykcji.
5. Sprawdzenie źródła MTO, dopasowanie nazw zawodników do aktywnych predykcji i przypisanie znaczników MTO.
6. Usunięcie operacyjnych predykcji starszych niż 72 godziny, z zachowaniem wcześniej rozliczonych historycznych rekordów.
7. Wygenerowanie typów Hades, Zeus i Hera na podstawie reguł model–rynek oraz aktualnych kursów BETFAN. MTO wyklucza zawodników oznaczonych w ostatnich 7 dniach.
8. Eksport danych predykcji, historycznych metryk, katalogu BETFAN i typów do plików JSON.
9. Publikacja wygenerowanych danych do `predyktor-www`. Push do gałęzi `main` uruchamia standardową publikację GitHub Pages.

### Czego pipeline już nie robi

- Nie pobiera `/results` z MoviOdds i nie aktualizuje wyników predykcji.
- Nie rozlicza zakładów Hades/Zeus/Hera.
- Nie zapisuje stawek, progresji, bankrolla, ROI ani statystyk strategii.
- Nie eksportuje kursów eFortuna/LVBet do statycznych plików JSON.
- Nie uruchamia osobnego postprocessingu ani page refresh.

## Reguły typów

- Hades: Over 2.5 seta, EDGE od 5 pp do poniżej 15 pp.
- Zeus: modelowy faworyt 2:0, wyłącznie BO3, EDGE od 15 pp do poniżej 25 pp.
- Hera: zwycięstwo faworyta modelu, EDGE od 5 pp do poniżej 25 pp.
- Każdy typ wymaga rozbieżności faworyta modelu i rynku oraz aktualnego kursu BETFAN dla właściwego rynku.
- Typy nie mają stawek. Nie są przechowywane jako zakłady i nie są rozliczane.

## Kursy eFortuna i LVBet

Frontend pobiera kursy z `https://predyktor-public-api.psz3ola4.workers.dev/odds`.
API udostępnia wyłącznie nadchodzące mecze, aktualne kursy, poprzedni kurs i pięć ostatnich obserwacji z datami. Odczyt jest publiczny, ale poświadczenia NeonDB pozostają wyłącznie w Cloudflare Worker.

## Historyczne wyniki predykcji

W bazie mogą pozostać wyniki rozliczone przed wyłączeniem procesu settlement. Nie będą aktualizowane o nowe wyniki. Dashboardowe statystyki i historia wyników są więc historycznym snapshotem, a nie bieżącą oceną nowych predykcji.

## Retencja

Oczekujące predykcje starsze niż 72 godziny są usuwane. Wcześniej rozliczone, prawidłowe wyniki historyczne pozostają w bazie. Tabele symulowanego ledgeru strategii `strategy_bets`, `strategy_paths` i `strategy_accounts` są wycofane.
