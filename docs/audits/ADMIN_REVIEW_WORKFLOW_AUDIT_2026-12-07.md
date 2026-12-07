# Audyt i poprawki panelu weryfikacji administratora — 2026-12-07

## Zakres
Audyt objął produkcyjną kolejkę tożsamości zawodników, sposób prezentacji propozycji w User API, listę podejrzanych wydarzeń, tabelę audytową scaleń wydarzeń oraz panel `predyktor-www`.

## Ustalenia z produkcji

### Tożsamość zawodników
Odczyt produkcyjnej tabeli `tennis_player_identity_review` wykazał:
- 55 rekordów oczekujących;
- 55/55 rekordów miało pustą tablicę `candidate_player_ids`;
- 48 rekordów BETFAN miało powód `no canonical player match`;
- pozostałe rekordy pochodziły z eFortuny, STS, Superbet i LVBet.

Dotychczasowe API zwracało wyłącznie profile zapisane wcześniej w `candidate_player_ids`. W przypadku pustej tablicy panel pokazywał wyłącznie ręczne wyszukiwanie, bez sugestii. Resolver celowo nie tworzy kanonicznego profilu na podstawie słabego dopasowania, co jest właściwą ochroną przed fałszywą tożsamością.

Nowa warstwa sugestii jest tylko podpowiedzią UI:
- szuka aktywnych profili współdzielących co najmniej dwa pełne tokeny nazwy;
- wyświetla maksymalnie 8 kandydatów;
- nie zatwierdza ani nie scala automatycznie;
- pozostawia ręczne wyszukiwanie;
- zatwierdzenie wymaga jawnego wyboru kandydata.

Na produkcyjnych danych kontrolne zapytanie wykazało 47 z 55 rekordów z co najmniej dwoma wspólnymi pełnymi tokenami (69 propozycji łącznie). Pozostałe rekordy pozostają do ręcznego wyszukania lub dodania do rejestru; nie są automatycznie przypisywane.

### Dopasowanie archiwum
Zakładka obsługuje `prediction_archive_identity_reviews`, czyli powiązanie kanonicznego profilu z historycznym identyfikatorem archiwalnym. Nie obsługuje uploadu plików. W panelu zmieniono nazwę z „Dopasowanie CSV” na „Dopasowanie archiwum” i doprecyzowano opis.

### Podejrzane mecze
Dotychczasowy endpoint `GET /admin/events/review` był tylko listą informacyjną. Nie istniała operacja scalania z poziomu panelu.

Kontrolne zapytanie produkcyjne znalazło 16 par, które spełniają konserwatywne kryteria:
- ten sam nieuporządkowany UUID pary zawodników;
- status obu rekordów `scheduled`;
- ta sama lokalna data Europe/Warsaw;
- różnica czasu nie większa niż 35 minut;
- nazwy turniejów identyczne po normalizacji albo jedna zawiera drugą;
- przynajmniej jeden rekord ma mapowanie dostawcy;
- brak kolizji, w której oba rekordy mają mapowanie od tego samego bukmachera.

Przykład z ekranu: Agustin Eduardo Cuellar Lorberg — Lucas Andrade da Silva. Jeden rekord nie miał żadnych mapowań dostawców, drugi miał mapowania pięciu dostawców. Z tego powodu poprzednia polityka wymagająca mapowań po obu stronach byłaby zbyt restrykcyjna.

## Wprowadzone poprawki

### Backend
- API tożsamości zwraca teraz bezpieczne sugestie tokenowe, kiedy brak zapisanych kandydatów.
- API wydarzeń zwraca pary rekordów, a nie pojedyncze karty bez akcji.
- Dodano endpoint POST do ręcznego scalania.
- Dodano migrację z atomową funkcją `admin_merge_tennis_events`.
- Funkcja ponownie sprawdza uprawnienie administratora i wszystkie warunki bezpieczeństwa w bazie.
- Przed zmianą zapisuje pełne snapshoty obu wydarzeń i mapowań w `tennis_event_merge_audit`.
- Przenosi mapowania dostawców na wybrany rekord zachowywany, a następnie usuwa wyłącznie rekord-duplikat.
- Kolizja dostawcy, inna para zawodników, status inny niż scheduled, różna data, odległość ponad 35 minut lub niezgodny turniej blokują operację.

### Frontend
- Pole ręcznego wyszukiwania jest zawsze dostępne przy weryfikacji zawodnika.
- Przycisk zatwierdzenia pozostaje nieaktywny, dopóki administrator nie wybierze profilu.
- Zakładka archiwum ma nazwę zgodną z rzeczywistą funkcją.
- W dopasowaniu meczów widoczne są oba rekordy, czasy, identyfikatory i mapowania dostawców.
- Administrator wybiera, który rekord zachować; scalenie wymaga dodatkowego potwierdzenia.

## Weryfikacja
- Migracja funkcji scalania została przygotowana na tymczasowej gałęzi Neon.
- Funkcja i uprawnienie EXECUTE dla `predyktor_user_api` zostały potwierdzone.
- Wywołanie funkcji z nieautoryzowanym aktorem zwróciło pusty wynik i nie wykonało zmian.
- Tymczasowa gałąź testowa została usunięta.
- Żadne rekordy produkcyjne nie zostały scalone ani zmienione podczas audytu.
- Migracja nie została zastosowana na produkcji.
