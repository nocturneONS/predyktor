# PREDYKTOR — wdrożenie produkcyjne

## Architektura

- NeonDB project: PREDYKTOR, account czhmajesty, region Frankfurt, PostgreSQL 18.
- Produkcyjna baza: neondb, jedyna gałąź production.
- GitHub Actions uruchamia pipeline co 12 godzin (00:00 i 12:00 UTC) oraz ręcznie.
- To repozytorium jest prywatne: zawiera modele ATP/WTA, archiwa CSV, feature engineering i kod pipeline'u.
- Publiczny dashboard znajduje się w osobnym repozytorium: https://github.com/nocturneONS/predyktor-www
- Pipeline publikuje do publicznego repozytorium wyłącznie pięć wygenerowanych plików JSON w katalogu data/. Nie kopiuje modeli, archiwów, kodu Pythona ani sekretów.
- Frontend jest utrzymywany bezpośrednio w publicznym repozytorium. Nie łączy się z Neon ani MoviOdds.
- Modele ATP/WTA są zamrożonymi artefaktami z katalogu models/. Pipeline nie trenuje i nie nadpisuje modeli.

## Sekrety GitHub Actions

W prywatnym repozytorium nocturneONS/predyktor, Settings → Secrets and variables → Actions:
- NEON_DATABASE_URL — connection string Neon dla gałęzi production i bazy neondb, z sslmode=require.
- PREDYKTOR_WWW_TOKEN — fine-grained personal access token ograniczony wyłącznie do publicznego repozytorium nocturneONS/predyktor-www, z uprawnieniem Repository permissions → Contents: Read and write.

Token nie może być umieszczony w kodzie ani w publicznym repozytorium. Nie dodawaj żadnego sekretu do repozytorium predyktor-www.

## Przepływ

1. Bezpieczne odświeżenie bieżących CSV TennisMyLife (ATP, WTA, Challenger, ATP Quali). Niepoprawny plik nie zastępuje poprzedniej kopii.
2. Budowa tabel cech z całego archiwum (training/*.csv, ignorowane przez Git); nie uruchamia treningu modeli.
3. Pobranie /odds?sport=tennis z MoviOdds z darmowym kluczem API w nagłówku X-API-Key (gzip).
4. Filtracja tylko prematch ATP, WTA i Challenger; ITF/UTR, deble, spotkania live oraz ligi nierozpoznane są odrzucane.
5. Rynek To Win Match (group_id=83). Wymagane są dwa aktualne kursy odpowiadające dokładnie nazwom home/away.
6. Nazwy zawodników są mapowane do archiwalnych ID wyłącznie przy jednoznacznym dopasowaniu po normalizacji. Nie stosuje się fuzzy matchingu. Brak lub niejednoznaczność ID oznacza pominięcie meczu.
7. ATP → model ATP; WTA → model WTA; Challenger → model ATP z poziomem ATP_CHALLENGER.
8. Unikalność provider + provider_match_id gwarantuje brak ponownej analizy tego samego fixture ID.
9. Predykcje i pełny payload wejściowy zapisują się w NeonDB.
10. Wyniki są rozliczane tylko po zgodnym MoviOdds fixture_id z /results?sport=tennis. Niejednoznaczny lub nieczytelny wynik pozostaje nierozliczony.
11. Pipeline eksportuje pięć plików JSON (`predictions.json`, `stats.json`, `unsettled.json`, `settled.json`, `strategies.json`) do katalogu tymczasowego runnera GitHub Actions.
12. Workflow kopiuje wyłącznie te pliki JSON do predyktor-www/data/ i aktualizuje publiczny dashboard. Modele, archiwa, kod silnika i sekrety nie opuszczają prywatnego repozytorium.

## Statystyki

Dashboard publikuje skuteczność modelu i rynku, wyniki setowe A:B, relację trafień model/rynek, Brier Score oraz podział ATP/WTA/Challenger. Nie liczy ROI, bo nie ma zdefiniowanej stawki i reguł rozliczania zakładów.

## Ograniczenia jakości danych

- Feed MoviOdds nie dostarcza w tym przepływie ID zawodników ani wiarygodnej nawierzchni; ID pochodzą z lokalnego archiwum, nawierzchnia tylko z jednoznacznego dopasowania nazwy turnieju.
- Klasyfikacja rozgrywek bazuje na nazwie ligi. Nieznane nazwy są pomijane, zamiast zgadywania.
- Wyniki są rozliczane po fixture ID. Wynik z innego identyfikatora nie zostanie automatycznie dopasowany do spotkania.
- Wskaźniki modelu nie są potwierdzeniem jakości predykcyjnej; nie wykonano w tym wdrożeniu backtestu ani ponownego treningu.

## GitHub Pages

W publicznym repozytorium nocturneONS/predyktor-www ustaw Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: main → Folder: /(root).
