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
3. Dopuszczamy również dokładną zgodność pełnego zestawu tokenów niezależnie od
   kolejności, ale tylko gdy każdy token jest pełnym słowem (bez inicjałów),
   zachowane są powtórzenia tokenów, a wynik wskazuje dokładnie jeden ID w archiwum
   właściwego touru.
4. ID archiwalne już przypisane do innego kanonicznego UUID nie może zostać
   przypisane ponownie przez alias. Konflikty i konkurujące roszczenia kilku profili
   pozostają nierozstrzygnięte.
5. Jeżeli nazwa pasuje do kilku zawodników, system nie scala rekordów. Tworzy
   prowizoryczny rekord i wpis do kolejki weryfikacji.
6. Nie wykorzystujemy kolejności uczestników ani oznaczeń HOME/AWAY do
   określania tożsamości.
7. Nowy provider nie wymaga nowych kolumn w `tennis_players`; dodaje tylko
   wiersz w tabeli identyfikatorów.

## Integracja

`src/player_registry.py` udostępnia wspólne funkcje rejestracji. Synchronizacja
BETFAN zapisuje ID uczestników z `participants[].participantId`, a identyfikatory
już obecne w `predictions` są zachowywane w namespace `predyktor_archive`.


## Kanoniczne wydarzenia i rynki

- `tennis_events` przechowuje wewnętrzny mecz i parę kanonicznych UUID zawodników.
- `tennis_event_provider_ids` mapuje ID wydarzenia, kategorię, turniej i slug konkretnego operatora.
- `tennis_event_markets` i `tennis_event_outcomes` przechowują rynki i selekcje bez zakładania wspólnych ID pomiędzy operatorami.
- `tennis_event_odds_history` zapisuje pierwszą zaobserwowaną cenę i każdą późniejszą zmianę.

ID zawodnika, meczu, turnieju, rynku i selekcji pozostają tekstowymi identyfikatorami providerów.
Nie wolno używać ID BETFAN jako ID eFortuny ani odwrotnie.

## eFortuna — potwierdzony adapter fixture-level

`src/efortuna.py` obsługuje potwierdzone w HAR endpointy:
- SEO slug → ID: `/offer/seo/api/v1_0/fixture/{slug}/id`
- szczegóły meczu: `/offer/structure/api/v1_0/fixture/{fixtureId}`
- rynki meczu: `/offer/markets/api/v1_0/fixture/{fixtureId}/markets`
- katalog turniejów: `/offer/structure/api/v1_0/sport/{sportId}/tournaments?categories=true&timeFilter={filter}`

Synchronizacja pojedynczego meczu:
```bash
NEON_DATABASE_URL='...' python scripts/refresh_efortuna_fixture.py \
  --slug dodin-o-hodzic-m \
  --url 'https://www.efortuna.pl/zaklady-bukmacherskie/tenis/wta-125-x/k-wta-angers-singiel/dodin-o-hodzic-m?tab=offer'
```

Adapter zapisuje identyfikatory zawodników, mapowanie wydarzenia, wszystkie zwrócone
rynki i selekcje oraz historię zmian kursów. Nie uruchamiamy jeszcze automatycznego
pełnego discovery eFortuny: trzeba potwierdzić dokładny endpoint zwracający listę
fixture'ów turnieju, a nie zgadywać jego ścieżkę na podstawie samego `fixturesCount`.


## Mapowanie predykcji do identyfikatorów archiwum

Silnik predykcji korzysta z identyfikatorów zawodników zapisanych w CSV, ale wydarzenia
z NeonDB używają UUID z `tennis_players`. Pipeline łączy te dwa poziomy w następującej
kolejności:

1. Bezpośredni identyfikator `predyktor_archive` z `tennis_player_provider_ids`,
   przypisany do kanonicznego UUID zawodnika.
2. Jeśli go brakuje, potwierdzony alias typu `display_name`, który wskazuje dokładnie
   na jeden identyfikator w archiwum właściwego touru.
3. Jeśli alias nie daje dokładnego dopasowania w oryginalnej kolejności, dopuszczamy
   unikalną zgodność pełnego zestawu tokenów bez względu na kolejność. Nie usuwamy,
   nie dodajemy ani nie skracamy tokenów; nazwy z inicjałami są wykluczone.
4. Na końcu dotychczasowe dokładne dopasowanie znormalizowanej pełnej nazwy do CSV.

Nie stosujemy podobieństwa tekstowego, dopasowania części nazwiska ani dopasowania
inicjałów. Nie przypisujemy jednego ID archiwalnego do kilku kanonicznych UUID.
Jeśli alias wskazuje na więcej niż jeden ID, ID jest już przypisane do innego profilu,
kilka profili rości sobie prawo do tego samego ID, profil jest prowizoryczny albo wynik
nie jest jednoznaczny, zawodnik nie zostaje dopasowany i predykcja jest pomijana.
Indeksy ATP (w tym Challenger i Qualify) oraz WTA są rozpatrywane oddzielnie.

## Jednorazowe zasilenie archiwum

Workflow `.github/workflows/player-registry-backfill.yml` uruchamia
`scripts/backfill_player_registry.py` na archiwach ATP, WTA, Challenger i kwalifikacji.
Najpierw można uruchomić go z `dry_run=true`, a następnie z `dry_run=false`
aby uzupełnić brakujące profile oraz metadane (kraj, ręka, wzrost).

Uruchomienie z GitHub Actions jest dostępne przez workflow
`.github/workflows/efortuna-fixture-refresh.yml` (Run workflow → podaj
`fixture_slug`, opcjonalnie `source_url`). Workflow zapisuje kursy i historię
do wspólnych tabel TENIS; nie publikuje jeszcze osobnego eksportu frontendu.
