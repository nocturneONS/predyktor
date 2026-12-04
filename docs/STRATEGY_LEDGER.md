# Hades / Zeus / Hera — reguły generowania typów

Strategie Hades, Zeus i Hera są wyłącznie zestawem reguł selekcji typów. Nie prowadzą symulowanych zakładów.

## Reguły

| Strategia | Typ | Warunek EDGE | Dodatkowe wymagania |
|---|---|---:|---|
| Hades | Powyżej 2,5 seta | 5–15 pp | Rozbieżność faworyta modelu i rynku; aktualny kurs BETFAN |
| Zeus | Faworyt modelu 2:0 | 15–25 pp | Wyłącznie BO3; aktualny kurs BETFAN |
| Hera | Zwycięstwo faworyta modelu | 5–25 pp | Rozbieżność faworyta modelu i rynku; aktualny kurs BETFAN |

Granice są dolnostronnie włączne i górnostronnie wyłączne. Przykładowo Hades wymaga EDGE >= 5 pp i < 15 pp.

## MTO

Przed wygenerowaniem typów pipeline odświeża źródło MTO. Jeśli jeden z zawodników meczu ma znacznik MTO z ostatnich 7 dni, mecz jest wykluczany ze wszystkich trzech strategii.

## Dane i operacje

- Reguły są wykonywane w `src/strategy_ledger.py` przez bezstanowy generator typów.
- Generator tylko odczytuje aktywne predykcje i zapisane kursy BETFAN.
- Wynik jest eksportowany jako `strategies.json` z mapą typów przypisanych do ID predykcji.
- Nie ma stawek ani możliwych wypłat.
- Nie ma progresji, bankrolla, historii zakładów, ROI, skuteczności ani rozliczeń strategii.
- Nie są tworzone nowe rekordy w bazie dla typów.
- Tabele `strategy_bets`, `strategy_paths` i `strategy_accounts` są usuwane przez aktualizację schematu.

## Kursy eFortuna i LVBet

Kursy tych providerów nie są częścią selekcji Hades/Zeus/Hera. Dashboard pobiera ich aktualne wartości i historię bezpośrednio przez read-only API Cloudflare z NeonDB.
