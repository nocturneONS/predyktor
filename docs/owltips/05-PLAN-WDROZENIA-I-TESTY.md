# OwlTips — plan wdrożenia, testy i Definition of Done

Wersja 1.0, 18.12.2026. Statusy: `ZROBIONE`, `DO ZROBIENIA`, `CZEKA NA DECYZJĘ`, `CZEKA NA OPERATORA`.
Kolejność wynika z ryzyka: najpierw zamknięcie publicznego dostępu do danych Premium, potem historia i ręczne Premium,
potem płatności w trybie testowym, na końcu uruchomienie produkcyjne po akceptacji operatorów.

## Faza 0 — warunek sprzedaży: dane Premium nie mogą być publiczne

| ID | Zadanie | Prio | Status | Zależy od | Testy / dowód |
|---|---|---|---|---|---|
| OT-01 | Przenieść dane dashboardu z publicznych plików `predyktor-www/data/*.json` (predykcje, edge, statystyki, strategie, H2H) za User API z zakresem wg planu; pipeline przestaje commitować te pliki do publicznego repo | P0 | DO ZROBIENIA | D-1 (zakres Free) | anonim/Free/Premium/admin na każdym nowym endpoincie; `curl` publicznego `data/predictions.json` → 404 po wdrożeniu |
| OT-02 | Decyzja o widoczności repozytoriów (`predyktor-www` z historią danych; `predyktor`) — prywatne repo lub nowe repo strony bez historii | P0 | CZEKA NA DECYZJĘ | — | stan repo w GitHub API |
| OT-03 | Usunąć z nawigacji „Stats Bets” i każdy element Strategic Value/AI; API odrzuca publikację `strategic_value` dla użytkowników | P1 | DO ZROBIENIA | — | test frontu (brak elementu), test API (422) |

## Faza 1 — historia, kontrakt typu, ręczne Premium (bez płatności)

| ID | Zadanie | Prio | Status | Zależy od | Testy / dowód |
|---|---|---|---|---|---|
| OT-10 | Niezmienność typu po publikacji, korekty jako rewizje, wycofanie, audyt | P1 | ZROBIONE (PR #276, 18.12) | — | 6 testów bazy, 9 testów API, sprawdzenie na stagingu |
| OT-11 | Kontrakt snapshotu publikacji (M-5): kurs, źródło kursu, rynek kanoniczny, linia, wersja; walidacja w `POST /admin/tips` | P1 | DO ZROBIENIA | — | test odrzucenia niepełnego snapshotu; próba zmiany kursu historycznego → odmowa |
| OT-12 | Powód zwrotu w rozliczeniu (M-6): krecz, odwołany, walkower | P1 | DO ZROBIENIA | — | testy rozliczeń: wygrany, przegrany, zwrot, odwołany, krecz |
| OT-13 | Historia rozliczonych typów i podstawowe statystyki (M-7) dla Free (i anonimów po D-2), bez limitu czasu | P1 | CZEKA NA DECYZJĘ (D-2, D-3, D-4) | OT-11, OT-12 | zgodność sum z rekordami źródłowymi; przegrane widoczne; typ wycofany widoczny ze statusem |
| OT-14 | Analiza przy typie zwracana dla widocznych typów | P2 | CZEKA NA DECYZJĘ (D-1) | — | test anonim/Free/Premium |
| OT-15 | Granty i przeliczanie uprawnień (M-3, M-4): ręczne nadanie/odebranie Premium z powodem i audytem; obecne `PATCH …/entitlement` przechodzi na granty | P1 | DO ZROBIENIA | — | testy: nadanie, odebranie, lifetime, wygaśnięcie, brak podwójnego przedłużenia |
| OT-16 | Zakres Free dla H2H/Form/kursów/predykcji wg tabeli uprawnień | P1 | CZEKA NA DECYZJĘ (D-1) | OT-01 | testy uprawnień dla każdego pola |

## Faza 2 — płatności w trybie testowym

| ID | Zadanie | Prio | Status | Zależy od | Testy / dowód |
|---|---|---|---|---|---|
| OT-20 | Schemat `billing` i produkty (M-1, M-2) | P1 | DO ZROBIENIA | — | testy migracji; ceny 999/1999/11999/19900 USD |
| OT-21 | Billing Worker + abstrakcja `PaymentProvider` + osobny login DB | P1 | DO ZROBIENIA | OT-20, OT-15 | testy jednostkowe mapowania zdarzeń |
| OT-22 | Stripe w trybie testowym (Checkout, subskrypcje, portal, webhooki) | P1 | DO ZROBIENIA (potrzebne konto Stripe i klucze testowe) | OT-21 | scenariusze płatności poniżej (Stripe CLI) |
| OT-23 | CoinGate sandbox (zamówienia, callbacki, ponowny odczyt) | P1 | DO ZROBIENIA (potrzebne konto sandbox) | OT-21 | scenariusze płatności poniżej |
| OT-24 | Panel konta: plan, okres, źródło, odnowienie, transakcje, anulowanie, przejście na Premium (wygląd wg wybranej koncepcji OwlTips) | P2 | DO ZROBIENIA | OT-22 | testy UI + czytelność komunikatów o odnowieniu |
| OT-25 | Panel admina: wyszukiwanie, granty, zamówienia, transakcje, zdarzenia, obsługa problemów | P2 | DO ZROBIENIA | OT-21 | testy autoryzacji i audytu |

## Faza 3 — uruchomienie produkcyjne

| ID | Zadanie | Prio | Status | Zależy od |
|---|---|---|---|---|
| OT-30 | Pisemna akceptacja modelu OwlTips przez Stripe | P0 dla startu | CZEKA NA OPERATORA (kontakt właściciela) | — |
| OT-31 | Pisemna akceptacja w KYB CoinGate | P0 dla startu | CZEKA NA OPERATORA | — |
| OT-32 | Regulamin, polityka prywatności i zwrotów, zgoda na natychmiastowe dostarczenie, VAT/ceny brutto | P0 dla startu | CZEKA NA DECYZJĘ (D-8, D-9, prawnik) | — |
| OT-33 | Klucze produkcyjne, webhooki produkcyjne, smoke test jedną realną płatnością i zwrotem | P0 dla startu | DO ZROBIENIA | OT-01, OT-30…32, Faza 2 |

Strategic Value i analiza AI nie mają zadań wdrożeniowych dla użytkowników do czasu przedstawienia metodologii (dok. 02, pkt 4–5).

## Plan testów

**Płatności** (staging, Stripe test mode i CoinGate sandbox; każdy przypadek z dowodem: zdarzenie w `payment_events`,
stan `orders`/`transactions`/`entitlement_grants`/`user_entitlements`, log z `correlation_id`):
udana płatność Stripe (każdy z 4 produktów) · udana płatność CoinGate · nieudana · oczekująca (async / `confirming`) ·
wygasła · zdublowany webhook (brak drugiego grantu) · opóźniony webhook (starsze zdarzenie nie cofa stanu) ·
nieprawidłowy podpis / token / IP (400, brak efektu) · zwrot pełny · częściowy · odnowienie · nieudane odnowienie ·
anulowanie (dostęp do końca okresu) · wygaśnięcie dostępu · niedopłata i nadpłata CoinGate · płatność po wygaśnięciu faktury.

**Uprawnienia** (dla każdego endpointu z danymi): anonim · Free · Premium · Premium po wygaśnięciu · Lifetime · admin ·
ręczne nadanie i odebranie. Próby obejścia: wywołanie API bez tokenu / z tokenem Free, zmiana parametrów (limit, plan,
`user_id`), cudze `order_id` (IDOR), odczyt prywatnego R2 i publicznych plików, ponowne użycie tokenu po wygaśnięciu.

**Historia**: wygrany · przegrany · zwrot · odwołany · krecz · korekta (nowa rewizja widoczna) · próba nadpisania
historycznego kursu (odmowa bazy) · zgodność statystyk z rekordami źródłowymi.

**Moduły**: Free nie dostaje pól Premium; Premium dostaje; nikt nie widzi Strategic Value/AI przed uruchomieniem;
AI nie zmienia predykcji ani typów.

## Definition of Done (każde zadanie)

1. Kod i migracje w PR do `architecture-v2`, CI zielone, testy z listy powyżej dla zakresu zadania.
2. Najpierw staging, potem produkcja; plan rollbacku w PR; wersja i rollback zapisane w raporcie.
3. Dowód działania na środowisku docelowym (wynik zapytania, odpowiedź API, log), nie tylko merge.
4. Aktualizacja: plan główny, rejestr decyzji, ten dokument (status), dokumentacja API/płatności/polityki.
5. Brak sekretów w repo; brak użycia `neondb_owner` w Workerach i pipeline'ach dodanych w zadaniu.
