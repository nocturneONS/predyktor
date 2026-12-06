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
5. Jeżeli kilka aktywnych profili ma identyczny kompletny zestaw tokenów, ale
   różną kolejność zapisu nazwy, wspólny resolver uruchamia transakcyjne
   scalanie `exact_full_name_token_set_v1`. Reguła zachowuje powtórzenia
   tokenów i nie obejmuje inicjałów. Konflikt danych biograficznych, ID providera,
   kluczy obcych lub mecz zawodnika z samym sobą blokuje całą operację. Dwa profile
   o identycznym zapisie nazwy bez wariantu kolejności pozostają w ręcznej weryfikacji.
   Nierozstrzygnięte dopasowania nadal trafiają do kolejki weryfikacji.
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


## Reguły ciągłe — obowiązują przy każdym imporcie i odświeżeniu

Powyższe zasady nie są procedurą jednorazowego backfillu. Są niezmiennikami rejestru,
które muszą być zachowane przez każdy adapter providera, synchronizację wydarzeń,
odświeżenie kursów, pipeline predykcyjny i każdą przyszłą migrację:

1. **Jeden aktywny profil kanoniczny na rozpoznaną osobę.** Profile po scaleniu
   pozostają jako tombstones z `merged_into_player_id`; nie mogą być wybierane
   przez resolver ani ponownie otrzymywać nowych ID providera.
2. **Pełny zestaw tokenów jest niezależny od kolejności.** Każdy token i jego
   krotność muszą się zgadzać. Inicjały, skróty, podobieństwo tekstowe i częściowe
   nazwiska mogą generować kandydatów do przeglądu, ale nigdy automatyczne linki.
3. **Wariant kolejności pełnej nazwy jest automatycznie scalany.** Jeżeli co
   najmniej dwa aktywne profile mają identyczny pełny multizbiór tokenów (wraz
   z krotnościami), ale różnią się kolejnością tokenów, resolver wywołuje
   `merge_exact_name_player_duplicates(uuid[])`. Funkcja wybiera profil
   powiązany z archive ID — zarówno w starszym namespace `predyktor_archive`, jak i
   w namespace tour-scoped `predyktor_archive:ATP` / `predyktor_archive:WTA` — a w
   pozostałych przypadkach najstarszy UUID.
   Wszystkie pozostałe profile stają się audytowalnymi tombstones. Identyczny zapis
   nazwy bez wariantu kolejności, inicjały i częściowe dopasowania nie są scalane.
4. **Nowe źródła korzystają z tego samego resolvera.** Nie wolno implementować
   osobnego, luźniejszego dopasowania w adapterze konkretnego bukmachera.
5. **Każde powiązanie archiwalne ma namespace źródła i touru.** Surowy
   archive ID bez kontekstu nie jest globalną tożsamością. Sezon i plik pozostają
   w dowodzie wystąpienia, natomiast provider ID jest mapowany w stabilnym
   namespace źródło/tour, aby identyczne ID ATP i WTA nie kolidowały.
6. **Brak danych jest potwierdzany tylko kompletnym skanem.** Nieczytelny,
   brakujący lub nieznany plik uniemożliwia status `NOT_FOUND_IN_ARCHIVE`.
7. **Scalanie jest transakcyjne i audytowalne.** Przed zmianą system sprawdza
   wszystkie klucze obce, kolizje identyfikatorów providerów i mecze, które
   po zmianie stałyby się meczami zawodnika z samym sobą. Wszystkie referencje
   są przepinane w jednej transakcji; profil źródłowy pozostaje tombstone.
8. **Automatyczne scalanie ma wąski, jawny wyjątek.** Użytkownik zatwierdził
   regułę `exact_full_name_token_set_v1` dla pełnych nazw zapisanych w
   różnej kolejności. Funkcja wymaga identycznego kompletnego multizbioru tokenów,
   co najmniej dwóch różnych kolejności zapisu, braku konfliktów biograficznych,
   braku kolizji ID providera, braku meczu zawodnika z samym sobą oraz obsługiwalnych
   kluczy obcych. Operacja jest atomowa i zapisuje automatyczne zatwierdzenie w
   tabeli audytu. Inne rodzaje scalania nadal wymagają jawnego approval dla
   dokładnej pary UUID oraz co najmniej dwóch niezależnych klas dowodów.
9. **Testy są częścią każdej zmiany.** CI uruchamia testy resolvera, audytu CSV
   i mechanizmu scalania dla zmian w rejestrze, migracjach i pipeline.

### Trwałe scalanie duplikatów

`src/player_identity_merge.py` udostępnia:
- `plan_player_identity_merge` — read-only preflight dla ręcznych, niestandardowych
  przypadków;
- `merge_player_identity` — domyślnie wyłącznie dry-run; ręczny zapis wymaga
  `apply=True` i obiektu zatwierdzenia z dowodami;
- `merge_exact_name_player_duplicates(uuid[])` — transakcyjna funkcja SQL
  wywoływana przez wspólny resolver przy wykryciu wariantów kolejności pełnej nazwy;
- `scripts/reconcile_exact_name_player_duplicates.py` — zbiorczy dry-run
  istniejących duplikatów; `--apply` uruchamia tę samą regułę w jednej transakcji.
- `scripts/merge_player_identities.py` — CLI dla pojedynczej pary; domyślnie
  wykonuje podgląd, a zapis wymaga jawnych flag `--apply` i `--approval-json`;
- `scripts/preview_player_identity_merges.py` — read-only preflight wszystkich
  kandydatów z pliku JSON, bez możliwości wykonania zapisu.

Scalenie nigdy nie usuwa profilu źródłowego. Przenosi powiązania dostawców,
aliasy i referencje wydarzeń, aktualizuje kolejkę weryfikacji, zachowuje
uzupełniające się dane profilu i zapisuje pełny ślad w
`tennis_player_identity_merges`. Jeśli nie da się bezpiecznie przenieść
wszystkich referencji, cała transakcja musi zostać wycofana.

### Kandydaci z audytu 6 grudnia 2026

Poniższe cztery pary zostały objęte zatwierdzoną regułą automatycznego scalania
pełnych nazw zapisanych w różnej kolejności:
- Brandon Perez / Perez Brandon — archive ID `P0D4`
- Karan Singh / Singh Karan — archive ID `S0RI`
- Leonardo Rossi / Rossi Leonardo — archive ID `R0H6`
- Pavel Lagutin / Lagutin Pavel — archive ID `L0N0`

Reguła działa także dla kolejnych przypadków, nie tylko tych czterech par.

Read-only skan produkcyjnej bazy z 6 grudnia 2026 wykrył łącznie 19 grup
(38 profili) spełniających warunek identycznego pełnego multizbioru tokenów
i różnej kolejności zapisu. Oprócz czterech par wymienionych wyżej jest 15
dodatkowych grup. W tym skanie nie wykryto konfliktów daty urodzenia, kraju,
ręczności, wzrostu, ID providera ani meczów zawodnika z samym sobą; pola
biograficzne są jednak nieuzupełnione. Funkcja SQL ponownie sprawdza te warunki
w chwili scalania oraz dodatkowo blokuje nieobsługiwane złożone klucze obce.

Zmiana w repozytorium nie wykonuje migracji ani zapisów w produkcyjnej NeonDB.
Istniejące profile zostaną scalone po wdrożeniu migracji i uruchomieniu
`scripts/reconcile_exact_name_player_duplicates.py --apply`, albo przy pierwszym
kolejnym wywołaniu wspólnego resolvera dla danej nazwy.


Przykładowy plik zatwierdzenia (wartości dowodów muszą pochodzić z rzeczywistej
weryfikacji, nie z samej zgodności nazw):

```json
{
  "reviewer": "reviewer-id",
  "reason": "Identity confirmed from independent authoritative records",
  "survivor_player_id": "UUID-OF-CANONICAL-PROFILE",
  "merged_player_id": "UUID-OF-DUPLICATE-PROFILE",
  "evidence": [
    {
      "kind": "official_player_profile",
      "reference": "URL-TO-OFFICIAL-PROFILE"
    },
    {
      "kind": "birth_date",
      "reference": "SOURCE-AND-VERIFIED-DATE"
    }
  ]
}
```

Podgląd bez zmian:
`python scripts/merge_player_identities.py --survivor UUID_A --duplicate UUID_B`

Zapis jest osobną, świadomą operacją:
`python scripts/merge_player_identities.py --survivor UUID_A --duplicate UUID_B --approval-json approval.json --apply`


Zbiorczy podgląd czterech kandydatów z audytu (po zastosowaniu migracji):
`python scripts/preview_player_identity_merges.py --candidate-file reports/player-identity-merge-candidates.json`
