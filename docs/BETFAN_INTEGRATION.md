# BETFAN — integracja katalogowa

## Jedno źródło prawdy

**Wszystkie kursy BETFAN są przechowywane i odczytywane wyłącznie z Neon Catalog.**

| Dane | Tabela |
|---|---|
| Wydarzenia | `betfan_catalog_events` |
| Rynki | `betfan_catalog_markets` |
| Selekcje i statusy | `betfan_catalog_outcomes` |
| Aktualne kursy | `betfan_catalog_odds_current` |
| Historia kursów | `betfan_catalog_odds_history` |

`betfan_catalog_odds_current` jest jedynym źródłem bieżącej ceny. `betfan_catalog_outcomes` przechowuje opis selekcji, status i surowy payload, nie kopię aktualnego kursu.

`tennis_events`, `tennis_players` i `tennis_event_provider_ids` służą wyłącznie do identyfikacji i powiązania meczu z kanonicznym wydarzeniem. Nie zapisujemy kursów BETFAN do `tennis_event_markets` ani `tennis_event_outcomes`.

Nie utrzymujemy kopii kursów w tabeli `predictions` ani w tabelach per-prediction. Wycofane tabele `betfan_events`, `betfan_market_outcomes`, `betfan_odds_current` i `betfan_odds_history` nie są częścią nowej architektury.

## Kategorie BETFAN

| Kategoria | ID |
|---|---:|
| ATP | 396 |
| WTA | 399 |
| WTA-125 | 1238 |
| Challenger | 210 |

WTA-125 jest wykrywane na podstawie kategorii BETFAN. W bazie kanonicznej nadal zachowuje tour WTA.

## Pobieranie i zapisywanie

1. Worker pobiera listy wydarzeń z endpointów kategorii.
2. Dla każdego kwalifikującego się singlowego wydarzenia pobiera szczegóły wraz z rynkami i selekcjami.
3. Zapisuje katalog w transakcji per wydarzenie.
4. Aktualizuje bieżące kursy w `betfan_catalog_odds_current`; historię prowadzi `betfan_catalog_odds_history`.
5. Opcjonalnie łączy wydarzenie z istniejącym rekordem kanonicznym przez `tennis_event_provider_ids`. Betfan nie tworzy nowych kanonicznych zawodników ani wydarzeń.

Dublety, ITF, Futures, UTR, wystawy i mecze live są pomijane zgodnie z regułami Workera.

## Aliasowanie zawodników

`betfan_player_aliases` przechowuje potwierdzone aliasy, a `betfan_alias_review` niejednoznaczne dopasowania do ręcznej weryfikacji. Te tabele służą identyfikacji uczestników, nie przechowują kursów.

## Publiczne API

- `GET /odds` odczytuje bieżące kursy BETFAN z `betfan_catalog_odds_current`.
- `GET /odds/catalogue` odczytuje rynki i selekcje z Neon Catalog; cena pochodzi wyłącznie z `betfan_catalog_odds_current`.
- Frontend nie odpytuje bezpośrednio BETFAN ani NeonDB.

## Zasada utrzymania

Nie dodawać drugiego zapisu ani fallbacku kursów BETFAN do tabel wspólnych lub tabel predykcji. Każda nowa funkcja BETFAN ma korzystać z Neon Catalog.
