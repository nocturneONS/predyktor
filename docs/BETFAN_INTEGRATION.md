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

1. `GET /api/v1/market/categories/{categoryId}/events` pobiera listę wydarzeń kategorii.
2. Z listy odczytywane są `eventId`, `eventName`, `eventStart` i `participants`.
3. Dopasowanie do predykcji odbywa się po dwóch kanonicznych ID zawodników, z kontrolą kategorii i czasu rozpoczęcia.
4. `GET /api/v1/market/events/{eventId}` pobiera szczegóły tylko wybranego meczu.
5. Przy odświeżaniu używany jest `GET /api/v1/market/game-outcomes-data/{outcomeIds}`; nie pobieramy ponownie całej oferty.

Identyfikator na końcu adresu strony meczu jest `eventId`. Przykładowo adres kończący się na `/43851096` wskazuje wydarzenie 43851096.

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
- `.github/workflows/predyktor-betfan-refresh.yml` odświeża zapisane outcome IDs co 4 godziny UTC, uruchamia ledger i publikuje aktualny eksport.
- Oba workflowy używają grupy concurrency `predyktor-production`, aby nie wykonywać równoległych zapisów do Neon.
- Wymagane sekrety workflowu: `NEON_DATABASE_URL` i `PREDYKTOR_WWW_TOKEN`. BETFAN nie wymaga klucza API w tej integracji.

## Walidacja zmian

Workflow `.github/workflows/betfan-tests.yml` uruchamia compileall i pełny zestaw unittest na push do gałęzi integracyjnej oraz przy pull requeście do main.
