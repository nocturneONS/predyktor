# Centralny rejestr zawodników TENIS

## Zasada

Jeden rzeczywisty zawodnik ma jeden wewnętrzny UUID w tabeli `tennis_players`.
Identyfikatory BETFAN, eFortuny, kolejnych bukmacherów i archiwów są przechowywane
w `tennis_player_provider_ids`. Nazwy, warianty zapisu i slugi trafiają do
`tennis_player_aliases`.

Rejestr nie zawiera pól `gender`, `tour`, `ATP`, `WTA`, `Challenger` ani
poziomu rozgrywek. To kontekst meczu lub turnieju, nie cecha tożsamości zawodnika.

## Tabele

- `tennis_players`: kanoniczny profil osoby (UUID, nazwa, opcjonalne dane profilu).
- `tennis_player_provider_ids`: unikalne ID zawodnika w danym źródle, jego nazwa i slug.
- `tennis_player_aliases`: nazwy i slugi ze źródłem oraz poziomem pewności.
- `tennis_player_identity_review`: przypadki, w których nazwa wskazuje na więcej niż jedną osobę.

## Reguły identyfikacji

1. Istniejące ID danego providera jest rozstrzygające i nie jest nadpisywane.
2. Przy braku ID dokładna znormalizowana nazwa może zostać powiązana z jednym
   istniejącym rekordem.
3. Jeżeli nazwa pasuje do kilku zawodników, system nie scala rekordów. Tworzy
   prowizoryczny rekord i wpis do kolejki weryfikacji.
4. Nie wykorzystujemy kolejności uczestników ani oznaczeń HOME/AWAY do
   określania tożsamości.
5. Nowy provider nie wymaga nowych kolumn w `tennis_players`; dodaje tylko
   wiersz w tabeli identyfikatorów.

## Integracja

`src/player_registry.py` udostępnia wspólne funkcje rejestracji. Synchronizacja
BETFAN zapisuje ID uczestników z `participants[].participantId`, a identyfikatory
już obecne w `predictions` są zachowywane w namespace `predyktor_legacy`.
