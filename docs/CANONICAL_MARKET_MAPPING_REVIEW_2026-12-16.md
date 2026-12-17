# PREDYKTOR — propozycja mapowania rynków tenisowych do zatwierdzenia

Data: 2026-12-16  
Branch: `feature/canonical-market-dictionary`  
Status: propozycja semantyczna oparta na danych staging; żaden alias nie został zatwierdzony ani użyty do łączenia kursów.

## Zakres zatwierdzony przez product ownera

Wyłącznie:
1. Zwycięzca meczu.
2. Suma gemów w meczu.
3. Liczba setów.
4. Handicap setowy meczu.
5. Dokładny wynik meczu w setach.

Poza zakresem: rynki pierwszego seta i innych okresów, handicap gemowy, sumy gemów zawodnika, zakłady na zawodnika i pozostałe rynki poboczne.

eFortuna `ufo:mtyp:0x-3t` jest jawnie wykluczona. Nie mapować jej do `MATCH_WINNER`, nie tworzyć dla niej profilu rozliczenia i nie pobierać jej do porównań.

## 1. Proponowane rodziny kanoniczne

| Canonical ID | Polska nazwa | Co opisuje | Parametry poza ID |
|---|---|---|---|
| `MATCH_WINNER` | Zwycięzca meczu | Kto wygra cały mecz | strona A/B; profil rozliczenia |
| `MATCH_TOTAL_GAMES` | Suma gemów w meczu | Łączna liczba gemów w całym meczu | linia; OVER/UNDER |
| `MATCH_TOTAL_SETS` | Liczba setów w meczu | Łączna liczba setów rozegranych w całym meczu | wariant O/U albo EXACT_COUNT; linia lub N |
| `MATCH_SET_HANDICAP` | Handicap setowy meczu | Handicap liczby setów dla konkretnego zawodnika | strona A/B; signed line |
| `MATCH_CORRECT_SCORE` | Dokładny wynik meczu | Końcowy wynik setowy | score A:B; BO3/BO5 ogranicza możliwe wyniki |

## 2. Zidentyfikowane aliasy — kandydaci do akceptacji

Wszystkie poniższe wpisy są **kandydatami**, nie zatwierdzonymi aliasami. Potwierdzenie oznacza, że kod i surowy kontrakt zostały zaobserwowane w odizolowanej bazie staging. Nie oznacza to jeszcze pełnego testu wszystkich przypadków brzegowych.

### MATCH_WINNER

| Bukmacher | Source type ID | Etykieta / selekcje | Proponowana interpretacja | Status |
|---|---|---|---|---|
| Betclic | `match_winner` | Zwycięzca meczu | MATCH_WINNER | kandydat |
| Betfan | `6` | Zwycięzca; nazwy zawodników | MATCH_WINNER | kandydat |
| eFortuna | `ufo:mtyp:0x-01` | Zwycięzca meczu (krecz=zwrot) | MATCH_WINNER + source settlement profile `RETIREMENT_REFUND` | kandydat |
| LVBet | `4162` | match winner | MATCH_WINNER | kandydat |
| STS | `259` | Zwycięzca meczu; line_id `1`; outcome `4` = source participant H, `5` = source participant A (387/387 each in persisted snapshot) | MATCH_WINNER; resolve provider A/H to canonical participants via event mapping | kandydat; selection orientation decoded |
| Superbet | `521` | Zwycięzca; preselected outcomes | MATCH_WINNER | kandydat |

eFortuna `ufo:mtyp:0x-3t` jest wykluczona, zgodnie z decyzją product ownera.

**Dodatkowy dowód z oficjalnej pomocy eFortuny (17.12.2026):** istnieje osobny kontrakt „Zwycięzca spotkania (krecz=brak zwrotu)”; selekcja `1`/`2` oznacza pierwszego/drugiego zawodnika w ofercie, a przerwanie meczu z powodu kontuzji nie powoduje zwrotu ([oficjalna pomoc eFortuny](https://pomoc.efortuna.pl/article/abc-gracza-sporty-walki/1240)). Nie ustalono jeszcze source type ID tego wariantu w staging. Nie wolno utożsamiać go z obserwowanym `ufo:mtyp:0x-01` („krecz=zwrot”) ani używać jawnie wykluczonego `ufo:mtyp:0x-3t` jako zamiennika. Pozostaje poza mapowaniem do czasu pozyskania własnego ID i pełnego payloadu selekcji.

**Persisted staging scope distinction (17.12.2026):** LVBet source class `3500` is `1 Set - Suma gemów` (set scope), while `16165` is player total games (including first-set player totals). Neither is `MATCH_TOTAL_GAMES`. LVBet match total games remains `4436`. Exact match score `10339` is persisted with the four BO3 score labels `2-0`, `2-1`, `0-2`, `1-2`; no BO5 selection sample was captured.

### MATCH_TOTAL_GAMES

| Bukmacher | Source type ID | Etykieta | Dane linii / selekcji | Status |
|---|---|---|---|---|
| Betclic | `total_games` | Łączna liczba gemów | specifier line + Poniżej/Powyżej | kandydat |
| Betfan | `47` | Liczba gemów | argument + Poniżej/Powyżej | kandydat |
| LVBet | `4436` | Mecz - Suma Gemów | `specifiers.line` + Poniżej/Powyżej | kandydat |
| eFortuna | `ufo:mtyp:0x-04` | Mecz: liczba gemów | Mniej niż / Więcej niż + linia | kandydat |
| STS | `268` | Liczba gemów | `+` / `-` + linia | kandydat |
| Superbet | `1002` | Liczba gemów | `special_bet_value` / `specifiers.total` + Poniżej/Powyżej | kandydat |

### MATCH_TOTAL_SETS

| Bukmacher | Source type ID | Etykieta | Wariant / selekcje | Status |
|---|---|---|---|---|
| Betclic | `total_sets` | Liczba setów | O/U 2.5 | kandydat |
| Betclic | `total_sets_exact` | Liczba setów | EXACT_COUNT: 2 lub 3 | kandydat |
| Betfan | `174` | Liczba setów | O/U; 2.5, 3.5, 4.5 w staging | kandydat |
| LVBet | `5292` | Mecz - Suma setów | O/U 2.5 w staging | kandydat |
| eFortuna | `ufo:mtyp:0x-0a` | Dokładna liczba setów (krecz=zwrot) | EXACT_COUNT: 2 → Under 2.5; 3 → Over 2.5 (BO3) | kandydat |
| STS | `479` | Liczba setów | O/U; `+` / `-` | kandydat |
| Superbet | `2392` | Liczba setów | O/U 2.5 | kandydat |
| Superbet | `237050` | Dokładna liczba setów | EXACT_COUNT: dokładnie 2 / dokładnie 3 | kandydat |

Dokładna liczba setów nie jest aliasem O/U. W bazie powinna być zachowana jako odrębny wariant kontraktu:
- `contract_variant=OVER_UNDER`: line + OVER/UNDER;
- `contract_variant=EXACT_COUNT`: `EXACTLY_N_SETS` + integer N.

Przeliczenie rzeczywistego wyniku meczu na rozliczenie linii O/U odbywa się osobno:

| Format | Sety rozegrane | Linie O/U wygrywające przy takim wyniku |
|---|---:|---|
| BO3 | 2 | Under 2.5 |
| BO3 | 3 | Over 2.5 |
| BO5 | 3 | Over 2.5, Under 3.5, Under 4.5, Under 5.5 |
| BO5 | 4 | Over 2.5, Over 3.5, Under 4.5, Under 5.5 |
| BO5 | 5 | Over 2.5, Over 3.5, Over 4.5, Under 5.5 |

Nie wolno używać kursu EXACTLY_N jako kursu O/U. Macierz służy do rozliczenia wyniku i analizy, a nie do utożsamiania cen różnych kontraktów.

### MATCH_SET_HANDICAP

| Bukmacher | Source type ID | Etykieta | Surowe selekcje | Status |
|---|---|---|---|---|
| Betclic | `sets_handicap` | Handicap setowy | nazwa zawodnika + `(+1,5)` / `(-1.5)`; line specifier 1.5 | kandydat |
| Betfan | `-2572` | Handicap setowy ±1.5 / ±2.5 | nazwa zawodnika + signed handicap; specifier ±1.5 / ±2.5 | kandydat |
| eFortuna | `ufo:mtyp:0x-03` | Mecz: handicap setowy (krecz=zwrot) | uczestnik 1/2 + signed ±1.5 | kandydat |
| STS | `265` | Sety - handicap | participant index `1` / `2` + signed handicap; map index to event home/away | kandydat |
| Superbet | `200776` | Handicap setowy | `specifiers.hcp` + participant-named selections | kandydat |
| LVBet | `3322` | Mecz - Handicap setowy | two live diagnostic lines with two selections each; no persisted `3322` row in current staging snapshot | kandydat; persisted coverage absent, side orientation to verify |

Zasada normalizacji:
- odczytaj zawodnika z outcome;
- dopasuj go do uczestnika kanonicznego meczu;
- zapisz `canonical_subject_player_id` oraz stronę A/B;
- zachowaj znak handicapu przy tym zawodniku;
- nie wyprowadzaj strony z kolejności outcomes ani kolejności graczy w evencie;
- jeżeli zawodnik lub znak nie są jednoznaczne, odrzuć mapowanie do czasu ręcznego review.

### MATCH_CORRECT_SCORE

| Bukmacher | Source type ID | Etykieta | Surowe selekcje | Status |
|---|---|---|---|---|
| Betclic | `exact_set_score` | Wynik w setach | 0-2, 1-2, 2-0, 2-1 | kandydat |
| Betfan | `42` | Dokładny wynik | 0:2, 1:2, 2:0, 2:1, 0:3, 1:3, 2:3, 3:0, 3:1, 3:2 | kandydat |
| LVBet | `10339` | set betting / Dokładny wynik meczu | 0-2, 1-2, 2-0, 2-1 | kandydat |
| eFortuna | `ufo:mtyp:0x-0c` | Mecz: dokładny wynik | 0:2, 1:2, 2:1, 2:0 | kandydat |
| STS | `285` | Dokładny wynik | `1157`=2:0, `1158`=2:1, `1159`=1:2, `1160`=0:2 from source definition | kandydat; selekcje zdekodowane |
| Superbet | `237052` | Dokładny wynik | 2:0, 2:1, 0:2, 1:2 | kandydat |

Wynik setowy musi być znormalizowany do dwóch stron kanonicznego eventu. BO3 dopuszcza zwycięstwo do dwóch setów, BO5 do trzech. Nie mapować dokładnego wyniku pierwszego seta do tej rodziny.

> **Uwaga dotycząca Betclic:** wartości `match_winner`, `total_games`, `total_sets`, `total_sets_exact`, `sets_handicap` i `exact_set_score` to `marketTypeId` tworzone przez adapter na podstawie nazw rynków i selekcji. Nie są to surowe numeryczne identyfikatory typu rynku z API Betclic.

## 3. Braki w aktualnym staging snapshot

Brak wpisu w tabelach nie oznacza, że bukmacher nie oferuje rynku. Obecne tabele odzwierciedlają filtry i zakres aktualnej ingestii.

| Bukmacher | Rodziny niepotwierdzone kodem w aktualnym staging |
|---|---|
| eFortuna | osobny O/U dla sumy setów nie wystąpił w próbce; dokładna liczba setów jest dostępna |
| STS | exact score decoded; `282` confirmed as parity and excluded; public sign semantics confirmed, raw outcome-ID to event-side mapping for `265` still pending |
| Superbet | wszystkie pięć rodzin potwierdzone; osobny zakład „zostanie rozegrany 3. set” pozostaje poza mapowaniem |
| LVBet | source class `3322` confirmed; signed-line orientation still requires participant-name resolution against the canonical event |

Dla tych braków trzeba przejrzeć provider-specific Worker i/lub wykonać kontrolowany odczyt surowej oferty. Nie wolno dopisywać kodów na podstawie samych nazw w dokumentacji bukmachera.

## 4. Negatywne mapowania — poza zakresem

Nie mapować do pięciu rodzin:
- Betclic `games_handicap` — handicap gemowy.
- Betclic `other:1-set-handicap-w-gemach` / `other:2-set-handicap-w-gemach` — handicap gemowy w konkretnym secie.
- Betfan `-2560` — handicap gemowy.
- Betfan `-2929` — handicap gemowy pierwszego seta.
- Betfan `-2970` — suma gemów pierwszego seta.
- Betfan `-2564` / `-2565` — sumy gemów konkretnego zawodnika.
- LVBet `16165` — sumy gemów konkretnego zawodnika.
- LVBet `3500` — suma gemów pierwszego seta.
- eFortuna `ufo:mtyp:0x-3t` — wykluczony warunkowy rynek zwycięzcy.
- eFortuna help article mentions a distinct `ZWYCIĘZCA SPOTKANIA (KRECZ=BRAK ZWROTU)` contract; source ID not yet found in live sample, do not merge with `0x-01`.
- eFortuna `ufo:mtyp:0x-0b` — parzysta/nieparzysta suma gemów, nie O/U.
- STS `293` — zwycięzca pierwszego seta, nie zwycięzca meczu.
- STS `282` — `24` = nieparzysta, `25` = parzysta; odd/even total-games parity, excluded.
- STS `262` — handicap gemowy meczu.
- Superbet `520` — handicap gemowy meczu; `1003` — handicap gemowy pierwszego seta; `527` — dokładny wynik pierwszego seta.
- Superbet `232690` — propozycja „zostanie rozegrany 3. set”; nie jest rynkiem EXACT_COUNT.

## 5. Decyzje do zatwierdzenia

Proszę sprawdzić semantykę rodzin i kandydatów, nie tylko same polskie etykiety:

1. Czy wszystkie sześć źródeł zwycięzcy z sekcji MATCH_WINNER opisuje ten sam podstawowy kontrakt, przy czym eFortuna `0x-01` ma jawny profil `RETIREMENT_REFUND`?
2. Czy Betclic `total_sets_exact` traktujemy jako EXACT_COUNT (2, 3), niezależny od O/U?
3. Czy handicap setowy ma być przechowywany jako signed line przypisany do konkretnego zawodnika (A/B), a nie jako abstrakcyjna para `+/-`?
4. Czy dokładny wynik ma być jednym kontraktem MATCH_CORRECT_SCORE, z możliwymi wynikami walidowanymi przez BO3/BO5?

Nie trzeba zatwierdzać brakujących kodów. Te zostaną uzupełnione dopiero po uzyskaniu surowych danych źródłowych.

## 6. Granice bezpieczeństwa / wdrożenia

- Wszystkie odczyty wykonano na odizolowanym staging Neon branch `br-green-river-bhcbm40k`.
- Kanoniczne tabele i aliasy nadal nie mają zatwierdzonych mapowań.
- Nie wykonano backfillu historycznych kursów.
- Nie zmieniano ingestii ani filtrów providerów.
- Nie zmieniano produkcyjnej bazy, Workerów ani frontendu.


## 7. Kontrolny audyt handicapu setowego w izolowanym staging (17.12.2026)

Odczyt wykonany bez zapisu na branchu Neon `user-api-staging-isolated-2026-12-16`.

### Betclic

- 234 zapisane rynki `sets_handicap`; każdy ma dokładnie dwie selekcje: jedną z dodatnim i jedną z ujemnym handicapem.
- Łącznie 468 selekcji.
- Adapter `normalizeBetclicMarkets` grupuje selekcje po wartości bezwzględnej linii, zachowując oryginalną nazwę selekcji i jej znak. Nowy test regresyjny obejmuje `Adhithya Ganesan (+1,5)` oraz `Alan Magadan (-1.5)`.
- Przy dopasowaniu do uczestników kanonicznego eventu, z użyciem aktualnych potwierdzonych aliasów Betclic, udało się przypisać 338/468 selekcji (162 do player_a, 176 do player_b); 130 pozostaje nierozpoznanych, bez przypadków dwuznacznych. Przykłady nierozpoznanych nazw mają często odwróconą kolejność imienia i nazwiska lub różnice zapisu.
- Dodatkowy test diagnostyczny, który porównuje dokładny multizbiór słów niezależnie od kolejności (bez fuzzy matching), wskazuje 112 z tych 130 jako kandydatów na aliasy do ręcznej weryfikacji; 18 nie ma nawet takiego kandydata. To nie jest zatwierdzenie mapowania ani podstawa do automatycznego sortowania nazw. Kandydaci mogą zostać dodani wyłącznie jako aliasy `pending` po weryfikacji tożsamości.
 
### Betfan

- 536 zapisanych rynków `-2572`: 254 pary linii ±1.5 oraz 14 par linii ±2.5.
- Każdy rynek ma dokładnie dwie selekcje z przeciwnymi znakami; łącznie 1 072 selekcje.
- `specifiers.line` oraz `market_type_name` opisują jedną stronę pary handicapowej, natomiast znak przypisany do konkretnego zawodnika znajduje się w `outcome_name` / `raw_payload.outcomeName`. Dla rynku `-1.5 / +1.5` przykładowe selekcje to zawodnik A `(-1.5)` i zawodnik B `(+1.5)`; dla odwrotnego wariantu selekcje mają odwrotne znaki. **Znak dla kanonicznej selekcji musi być odczytywany z outcome, nigdy kopiowany z market-level specifier.**
- Potwierdzone aliasy Betfan pozwalają przypisać 1 058/1 072 selekcji do uczestników (528 do player_a, 530 do player_b); 14 pozostaje nierozpoznanych, bez przypadków dwuznacznych.

### Wniosek implementacyjny i status

- Aktualny `ApprovedMarketKind` w `workers/shared/market-catalogue.ts` zawiera tylko `match_winner`, `total_sets`, `correct_score` i `total_games`; nie ma jeszcze `MATCH_SET_HANDICAP` ani parsera kanonicznej selekcji z podpisanym handicapem i graczem.
- W staging wszystkie 770 rynków z tych dwóch źródeł mają `approved_market_kind IS NULL`, `canonical_market_id IS NULL` i `canonical_subject_player_id IS NULL`. To prawidłowy stan fail-closed, a nie potwierdzenie mapowania.
- Dla STS `265`, eFortuna `ufo:mtyp:0x-03`, Superbet `200776` i LVBet `3322` nadal nie ma zapisanych w aktualnym snapshotcie wierszy handicapu setowego; wcześniejsze obserwacje LVBet/STS pozostają diagnostyczne. Nie wolno uznać tych providerów za zweryfikowane na podstawie samych nazw.
- Żaden alias handicapu setowego nie został zatwierdzony. Następny etap wymaga: (1) jawnego modelu `signed_line + canonical_subject_player_id`, (2) rozstrzygnięcia nierozpoznanych nazw przez zatwierdzone aliasy, (3) surowych przykładów pozostałych czterech providerów oraz (4) osobnych profili rozliczenia dla krecz/walkower, jeżeli źródłowe kontrakty się różnią.


### Ważna uwaga do modelu danych handicapu

Obecna migracja dodaje `canonical_subject_player_id` i `canonical_line` do tabeli rynku (`tennis_event_markets` / `betfan_catalog_markets`). To wystarcza dla rynku, który dotyczy jednego zawodnika, np. sumy gemów zawodnika, ale **nie wystarcza dla dwustronnego handicapu setowego**: pojedynczy market ma dwie selekcje, każda dotyczy innego zawodnika i ma przeciwny signed line.

Dla handicapu setowego nie należy więc wpisywać jednego `canonical_subject_player_id` ani jednego signed `canonical_line` na poziomie marketu. Zalecany model przed implementacją mapowania:
- market: `canonical_market_id = MATCH_SET_HANDICAP`; market-level `canonical_subject_player_id` pozostaje NULL, a market-level `canonical_line` może przechowywać wyłącznie wspólną dodatnią wartość bezwzględną linii (np. `1.5`), nigdy znak przypisany do zawodnika;
- outcome: własne `canonical_subject_player_id` oraz własny signed `canonical_line` (np. zawodnik A `-1.5`, zawodnik B `+1.5`);
- `canonical_selection_id = PLAYER_SET_HANDICAP` wskazuje typ selekcji handicapowej; `canonical_selection_value` może dodatkowo zachować źródłową wartość do audytu;
- dla rynków jednozawodnikowych, np. player total games, obecne market-level `canonical_subject_player_id` nadal ma sens.
 
Migracja w gałęzi PR została rozszerzona o outcome-level `canonical_subject_player_id`, signed `canonical_line`, klucz selekcji `PLAYER_SET_HANDICAP`, klucze obce oraz CHECK wymagający zawodnika i signed line dla tej selekcji. Zmiana pozostaje wyłącznie w draft PR; nie została zastosowana na staging ani produkcji. W `workers/shared/market-catalogue.ts` dodano też parser jawnej nazwy selekcji `parsePlayerSetHandicapSelection` (obsługuje znak plus/minus, kropkę/przecinek i Unicode minus); zwraca nazwę zawodnika oraz signed line, ale celowo nie rozwiązuje ID zawodnika i nie zatwierdza rynku.

To jest wymóg wynikający z dwóch różnych selekcji obecnych w jednym źródłowym rynku Betclic/Betfan, a nie tylko preferencja implementacyjna. Przed zatwierdzeniem handicapu trzeba rozszerzyć schemat outcome-level albo zdefiniować równie jednoznaczny, walidowalny kontrakt strukturalny. Do tego czasu handicap pozostaje niezatwierdzony i poza kanonicznym katalogiem.
