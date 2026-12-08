# BETFAN — wspólny model dostawcy kursów

## Zasada architektoniczna

BETFAN jest równorzędnym dostawcą kursów. Nie ma osobnego modelu przechowywania katalogu, selekcji ani cen. Po pobraniu danych źródłowych Worker normalizuje je do tego samego kontraktu i zapisuje w tych samych tabelach co pozostali bukmacherzy.

| Dane | Wspólne tabele |
|---|---|
| Kanoniczne wydarzenie | `tennis_events` |
| ID wydarzenia Betfan | `tennis_event_provider_ids` |
| Wszystkie rynki | `tennis_event_markets` |
| Wszystkie selekcje i bieżące kursy | `tennis_event_outcomes` |
| Pierwsza obserwacja kursu | `tennis_event_odds_history` |

`approved_market_kind` i `approved_selection` określają, które rynki/selekcje są obsługiwane przez aktualny model. Nie ograniczają zapisu katalogu: rynki nieobsługiwane także są zachowywane, razem z identyfikatorami, statusami i liniami w `specifiers`.

## Kategorie BETFAN

| Kategoria | ID |
|---|---:|
| ATP | 396 |
| WTA | 399 |
| WTA-125 | 1238 |
| Challenger | 210 |

WTA-125 pozostaje kategorią źródłową BETFAN, ale w kanonicznym modelu korzysta z uniwersum WTA.

## Pobieranie i zapis

1. Worker pobiera listy wydarzeń z endpointów kategorii i szczegóły kwalifikujących się singlowych wydarzeń.
2. Pobieranie, limity, retry i format żądań pozostają specyficzne dla API Betfan.
3. Warstwa persystencji jest wspólna: najpierw dopasowuje obie nazwy zawodników i datę do jednego wydarzenia kanonicznego, następnie zapisuje mapping, rynki, selekcje, bieżące kursy i historię w `tennis_event_*`.
4. Betfan nie tworzy nowych kanonicznych zawodników ani wydarzeń. Jeśli nie ma jednoznacznego dopasowania do wydarzenia już zakotwiczonego przez STS/innego dostawcę, fixture jest pomijany i raportowany; nie powstaje drugi, osierocony katalog.
5. Każde wydarzenie jest zapisywane transakcyjnie. Ponowne pobranie aktualizuje istniejące rekordy przez identyfikatory dostawcy, nie tworzy duplikatów.

## Rynki, linie i selekcje

- Każdy rynek z identyfikatorem `gameId` jest zapisywany jako `provider_market_id`.
- `gameType` jest zachowywany jako `market_type_id` / `market_kind`.
- Nazwa rynku jest zapisywana w `market_name` i `market_type_name`.
- `argument` jest zachowywany jako `specifiers.line`, gdy Betfan udostępnia linię.
- Każda selekcja z `outcomeId` jest zapisywana z nazwą, statusem i surowym payloadem.
- Kurs bieżący trafia do `tennis_event_outcomes.odds`; zatwierdzenie do predykcji jest oznaczane przez `approved_selection`.
- Pierwszy zapis poprawnego kursu trafia do `tennis_event_odds_history`, zgodnie ze wspólną semantyką pozostałych providerów.

Dublety, ITF, Futures, UTR, wystawy i mecze live są pomijane zgodnie z regułami odkrywania Betfan. Sam sposób pobierania nie jest ujednolicany z innymi bukmacherami.

## Publiczne API

`GET /odds` i `GET /odds/catalogue` odczytują Betfan z tych samych wspólnych tabel co pozostałych dostawców. Nie ma osobnej gałęzi SQL ani fallbacku do `betfan_catalog_*`.

## Migracja historycznych danych

`migrations/20261208_betfan_shared_provider_schema.sql` kopiuje historyczne rynki, selekcje, bieżące ceny i historię do wspólnych tabel. Migracja jest idempotentna i nie usuwa tabel `betfan_catalog_*`. Niezmapowane wydarzenia pozostają w starym katalogu do czasu bezpiecznego powiązania; nie są automatycznie przypisywane do kanonicznych wydarzeń.

Stare tabele są wyłącznie archiwum/źródłem rollbacku w okresie przejściowym. Po migracji i weryfikacji Worker oraz API nie mogą ich już odczytywać ani zapisywać.

## Aliasowanie zawodników

`betfan_player_aliases` i `betfan_alias_review` pozostają narzędziami pomocniczymi do kontroli tożsamości. Nie są alternatywnym magazynem kursów ani rynków.
