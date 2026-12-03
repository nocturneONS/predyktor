# BETFAN — integracja kursów tenisowych

## Źródła i odpowiedzialność

- MoviOdds pozostaje źródłem terminarza, wyników, kursów referencyjnych modelu, prawdopodobieństw rynkowych i EDGE.
- BETFAN dostarcza kursy prezentowane na dashboardzie oraz kursy używane przez ledger Hades / Zeus / Hera.
- Frontend nie łączy się bezpośrednio z BETFAN ani NeonDB. Otrzymuje wyłącznie eksport JSON z backendu.

## Kategorie BETFAN

| Kategoria | ID |
|---|---:|
| ATP | 396 |
| WTA | 399 |
| WTA-125 | 1238 |
| Challenger | 210 |

WTA-125 jest wykrywane na podstawie nazwy ligi MoviOdds. W bazie nadal zachowuje `tour='WTA'` i modelowe `competition_level='WTA_TOUR'`; osobna kategoria jest używana wyłącznie do pobrania oferty BETFAN.

## API i identyfikacja wydarzeń

1. `GET /api/v1/market/categories/{categoryId}/events` pobiera listę wydarzeń kategorii ATP, WTA, WTA-125 i Challenger.
2. Z listy wydarzeń zapisujemy `eventId`, czas rozpoczęcia, parę zawodników oraz dostępne metadane turnieju/kraju; deble są pomijane, gdy w nazwie meczu lub uczestnika występuje `/`.
3. Dla singlowych wydarzeń pobieramy `GET /api/v1/market/events/{eventId}` z limitem czasu 8 s, bez automatycznych ponowień. Błąd jednego meczu nie blokuje kolejnych.
4. Dane listy są zapisywane przed pobieraniem szczegółów, więc tablica `Nadchodzące` może wyświetlić mecze nawet wtedy, gdy część szczegółów rynków jest chwilowo niedostępna.
5. Z odpowiedzi szczegółów zapisujemy wszystkie `games[]` i `outcomes[]`.
6. Dopasowanie do predykcji odbywa się niezależnie, po dwóch kanonicznych ID zawodników, z kontrolą kategorii i czasu rozpoczęcia.
7. `GET /api/v1/market/game-outcomes-data/{outcomeIds}` nadal odświeża mapowania kursów używanych przez strategie.

Identyfikator na końcu adresu strony meczu jest `eventId`. Przykładowo adres kończący się na `/43851096` wskazuje wydarzenie 43851096.

## Pełny katalog rynków

Tabele `betfan_catalog_events`, `betfan_catalog_markets`, `betfan_catalog_outcomes`, `betfan_catalog_odds_current` i `betfan_catalog_odds_history` przechowują kompletną ofertę zwracaną przez endpoint szczegółów wydarzenia. Każdy rynek (`game`) i każda selekcja (`outcome`) są zapisane osobno, wraz z surowym JSON API. Historia dopisuje kurs przy pierwszym odczycie i każdej zmianie; bieżący rekord przechowuje ostatnią wartość. Katalog jest niezależny od tabeli `predictions`, więc obejmuje również mecze bez typów PREDYKTORA.

## Obsługiwane rynki

Parser identyfikuje rynki na podstawie nazwy, `gameType` i argumentu:

| Strategia | Nazwa rynku | gameType | Warunek |
|---|---|---:|---|
| Hera | Zwycięzca | 6 | outcome odpowiada faworytowi modelu |
| Hades | Liczba setów | 174 | argument 2.5, outcome Powyżej 2.5 |
| Zeus | Dokładny wynik | 42 | 2:0 dla faworyta modelu, tylko BO3 |

Zeus nie jest oferowany dla BO5. Hades rozlicza Over 2.5 jako co najmniej trzy sety. Hera rozlicza zwycięzcę meczu na podstawie `winner_side`, również dla BO5.

## Aliasowanie zawodników

Tabela `betfan_player_aliases` przechowuje potwierdzone aliasy do kanonicznego ID zawodnika.

Poziomy dopasowania:
1. Dokładna nazwa po normalizacji Unicode, znaków diakrytycznych i interpunkcji.
2. Alias potwierdzony wcześniej automatycznie lub ręcznie.
3. Inicjał + nazwisko, np. `C. Gauff`, tylko gdy pasuje do dokładnie jednego kanonicznego zawodnika.
4. Dopasowanie niejednoznaczne trafia do `betfan_alias_review`; nie jest automatycznie łączone.

Przykład: `Coco Gauff` i `Cori Gauff` pozostają osobnymi zawodniczkami. Alias `C. Gauff` zostanie automatycznie przypisany tylko wtedy, gdy w indeksie zawodników istnieje jeden możliwy kandydat.

Ręczne rozstrzygnięcie:
```bash
NEON_DATABASE_URL='...' python scripts/resolve_betfan_alias.py --review-id 123 --player-id 109061
NEON_DATABASE_URL='...' python scripts/resolve_betfan_alias.py --review-id 123 --reject
```

## Historia kursów i ledger

- `betfan_odds_current` przechowuje ostatni kurs i czas ostatniego odczytu.
- `betfan_odds_history` dopisuje rekord tylko wtedy, gdy kurs się zmienił.
- `betfan_market_outcomes` przechowuje mapowanie predykcji na event, game i outcome.
- `predictions.betfan_odds` jest snapshotem używanym przez frontend i ledger.
- `strategy_bets` przechowuje kurs, źródło, czas snapshotu, rynek i wybór.
- Oczekujące symulacje są aktualizowane do najnowszego kursu BETFAN. Po settlement kurs zakładu jest zamrożony.
- Brak aktywnego kursu nie powoduje fallbacku do MoviOdds ani stałej wartości. Pending symulacja bez aktywnego rynku jest void.
- Dane kursowe można później usunąć po zakończeniu rozliczeń; historia `strategy_bets` pozostaje niezależna.

## Uruchamianie

- Główny pipeline wykonuje discovery po utworzeniu nowych predykcji.
- `.github/workflows/predyktor-betfan-refresh.yml` uruchamia się co 4 godziny UTC o HH:50. Odświeża pełny katalog wydarzeń na dziś i jutro, zapisuje wszystkie rynki i selekcje, odświeża outcome IDs strategii, uruchamia ledger i publikuje aktualny eksport.
- eFortuna jest obecnie zaplanowana na HH:52 UTC, czyli dwie minuty po BETFAN.
- Oba workflowy używają wspólnej grupy concurrency `predyktor-production`, podobnie jak główny pipeline i cleanup, aby nie wykonywać równoległych zapisów do Neon.
- To harmonogram przejściowy GitHub Actions. Docelowo te same sloty zostaną przeniesione do Cloudflare Cron Triggers po wdrożeniu i walidacji obu Workerów.
- Wymagane sekrety workflowu: `NEON_DATABASE_URL` i `PREDYKTOR_WWW_TOKEN`. BETFAN nie wymaga klucza API w tej integracji.

## Walidacja zmian

Workflow `.github/workflows/betfan-tests.yml` uruchamia compileall i pełny zestaw unittest na push do gałęzi integracyjnej oraz przy pull requeście do main.
