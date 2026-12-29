# OwlTips — plan wdrożenia, testy i Definition of Done

Wersja 1.1, 18.12.2026 (popołudnie). Statusy: `ZROBIONE`, `DO ZROBIENIA`, `CZEKA NA DECYZJĘ`, `CZEKA NA OPERATORA`, `ODŁOŻONE`.
Decyzja właściciela z 18.12, 13:35: Fazy 0 i 1 realizujemy teraz; **płatności (dawne Fazy 2 i 3) przeniesione na sam
koniec planu jako Etap 10 i nie są wdrażane na tym etapie.**

## Faza 0 — warunek sprzedaży: dane Premium nie mogą być publiczne

| ID | Zadanie | Prio | Status | Zależy od | Testy / dowód |
|---|---|---|---|---|---|
| OT-01 | Przenieść dane dashboardu z publicznych plików `predyktor-www/data/*.json` (predykcje, edge, statystyki, strategie, H2H) za User API z zakresem wg planu; pipeline przestaje commitować te pliki do publicznego repo | P0 | ZROBIONE 18.12 (predyktor #278, #279; www #153): pipeline zapisuje do prywatnego R2 `dashboard/latest/`, `GET /strategy-picks` (Free 3, Premium wszystkie), publiczne pliki usunięte (404), snapshot publisher czyta H2H z R2 | D-1 (zakres Free) | anonim/Free/Premium/admin na każdym nowym endpoincie; `curl` publicznego `data/predictions.json` → 404 po wdrożeniu |
| OT-02 | Repozytoria prywatne (`predyktor-www` z historią danych i `predyktor`) | P0 | ZAPLANOWANE na styczeń 2027 (decyzja 18.12: GitHub Free, w grudniu brak minut Actions). Warunki: OT-04 (hosting poza GitHub Pages) i OT-05 (zużycie Actions) |
| OT-04 | Hosting strony na Cloudflare Pages pod owltips.app (GitHub Pages nie obsłuży prywatnego repo na planie Free) | P0 | W TOKU: projekt Pages `owltips` i wdrożenie zrobione (predyktor #282, #284; działa owltips.pages.dev), User API akceptuje origin owltips.app (#283). Zostało: rekordy DNS dla owltips.app i www (CNAME → owltips.pages.dev), adresy w Supabase Auth (Site URL i Redirect URLs), potem wyłączenie GitHub Pages; docelowo integracja Git w Cloudflare Pages (bez minut Actions) |
| OT-05 | Ograniczyć zużycie GitHub Actions przed przejściem na prywatne repo: ok. 1 840 minut tygodniowo w obu repo (tydzień do 18.12; plan Free dla prywatnych repo: 2 000 minut miesięcznie) — połączyć zdublowane workflowy testów, filtry ścieżek, bez uruchamiania na każdym pushu, deploy strony przez integrację Git Cloudflare | P1 | DO ZROBIENIA (przed styczniem) |
| OT-03 | Usunąć z nawigacji „Stats Bets” i każdy element Strategic Value/AI; API odrzuca publikację `strategic_value` dla użytkowników | P1 | ZROBIONE 18.12 (www #153, #155; predyktor #280): bez „Stats Bets”, ukryte puste sekcje Wiadomości/Czat/Bukmacherzy, API zwraca 422 dla `strategic_value` (i dla `value` do czasu `ENABLE_VALUE_TIPS`) | — | test frontu (brak elementu), test API (422) |

## Faza 1 — historia, kontrakt typu, ręczne Premium (bez płatności)

| ID | Zadanie | Prio | Status | Zależy od | Testy / dowód |
|---|---|---|---|---|---|
| OT-10 | Niezmienność typu po publikacji, korekty jako rewizje, wycofanie, audyt | P1 | ZROBIONE (PR #276, 18.12) | — | 6 testów bazy, 9 testów API, sprawdzenie na stagingu |
| OT-11 | Kontrakt snapshotu publikacji (M-5): kurs, źródło kursu, rynek kanoniczny, selekcja; kurs zamrożony także dla korekt | P1 | ZROBIONE 18.12 (predyktor #280): baza odrzuca publikację bez `odds`>1, `odds_source`, `canonical_market_id`, `selection_label` (API 422) | — | test odrzucenia niepełnego snapshotu; próba zmiany kursu historycznego → odmowa |
| OT-12 | Powód zwrotu w rozliczeniu (M-6): krecz, odwołany, walkower | P1 | ZROBIONE 18.12 (#280, www #154) | — | testy rozliczeń: wygrany, przegrany, zwrot, odwołany, krecz |
| OT-13 | Historia rozliczonych typów i podstawowe statystyki (M-7) dla wszystkich, bez limitu czasu | P1 | ZROBIONE 18.12 (#280, www #155): widok `published_tip_history`, publiczne `GET /history` i `/history/stats`; w platformie „Historia typów” zastąpiła **zahardkodowane demonstracyjne statystyki** (64 typy, 65,6%, ROI +18,4%) | OT-11, OT-12 | zgodność sum z rekordami źródłowymi; przegrane widoczne; typ wycofany widoczny ze statusem |
| OT-14 | Analiza przy typie zwracana dla widocznych typów | P2 | ZROBIONE 18.12 (#280) | — | test anonim/Free/Premium |
| OT-15 | Granty i przeliczanie uprawnień: ręczne nadanie/odebranie Premium z powodem i audytem | P1 | ZROBIONE 18.12 (#280): `entitlement_grants`, `recompute_entitlement()`, `admin_set_premium/admin_revoke_premium`; API admina nie ma już bezpośredniego zapisu do `user_entitlements` | — | testy: nadanie, odebranie, lifetime, wygaśnięcie, brak podwójnego przedłużenia |
| OT-16 | Zakres Free dla H2H/Form/kursów/predykcji wg tabeli uprawnień | P1 | DO ZROBIENIA przy budowie widoku meczu (Etap 6, redesign OwlTips); dziś dashboard nie pokazuje tych danych poza typami | OT-01 | testy uprawnień dla każdego pola |

Strategic Value i analiza AI nie mają zadań wdrożeniowych dla użytkowników do czasu przedstawienia metodologii (dok. 02, pkt 4–5).

## Etap 10 (koniec planu) — płatności i subskrypcje — ODŁOŻONE

> **Aktualizacja 18.12.2026:** zakres Etapu 10 to kryptowaluty (Crypto-Only) + PayPal oraz ocena pośredników Zeyla/QuadraPay/Patreon — pełny plan, decyzje, kolejność i DoD w `07-PLATNOSCI-KRYPTO-PAYPAL.md`. Punkty 10.1–10.2 poniżej (Stripe/CoinGate) są nieaktualne jako plan.

## Etap 11 — GitHub Actions przed prywatnymi repozytoriami (grudzień 2026)

- Zrobione 18.12: jeden workflow testów Pythona zamiast pięciu, deploye tylko przez workflow_dispatch, Workers CI z dry-runem konfiguracji produkcyjnych, anulowanie starszych uruchomień w PR (predyktor #286, #287); jeden workflow frontendu zamiast czterech (predyktor-www #156); monitoring ML raz dziennie (#288, #289).
- Zostało: tygodniowy pomiar (cel < 1500 min/mies.); styczeń 2027 — repozytoria prywatne, wyłączenie GitHub Pages.

## Etap 12 — Grafana (ostatni etap planu)

- Brief centrum monitoringu w planie głównym v1.10. Start od Fazy A (audyt, bez zmian produkcyjnych): `docs/observability/ARCHITECTURE.md`.


Decyzja właściciela z 18.12.2026: nie wdrażamy płatności na tym etapie. Projekt (dok. 03), weryfikacja operatorów (dok. 04)
i lista zadań zostają, żeby można było wrócić bez ponownej analizy. Do tego czasu Premium nadaje wyłącznie administrator
(granty z powodem i audytem, OT-15).

### 10.1 Płatności w trybie testowym (dawna Faza 2)

| ID | Zadanie | Prio | Status | Zależy od | Testy / dowód |
|---|---|---|---|---|---|
| OT-20 | Schemat `billing` i produkty (M-1, M-2) | P1 | ODŁOŻONE | — | testy migracji; ceny 999/1999/11999/19900 USD |
| OT-21 | Billing Worker + abstrakcja `PaymentProvider` + osobny login DB | P1 | ODŁOŻONE | OT-20, OT-15 | testy jednostkowe mapowania zdarzeń |
| OT-22 | Stripe w trybie testowym (Checkout, subskrypcje, portal, webhooki) | P1 | ODŁOŻONE | OT-21 | scenariusze płatności poniżej (Stripe CLI) |
| OT-23 | CoinGate sandbox (zamówienia, callbacki, ponowny odczyt) | P1 | ODŁOŻONE | OT-21 | scenariusze płatności poniżej |
| OT-24 | Panel konta: plan, okres, źródło, odnowienie, transakcje, anulowanie, przejście na Premium (wygląd wg wybranej koncepcji OwlTips) | P2 | ODŁOŻONE | OT-22 | testy UI + czytelność komunikatów o odnowieniu |
| OT-25 | Panel admina: wyszukiwanie, granty, zamówienia, transakcje, zdarzenia, obsługa problemów | P2 | ODŁOŻONE | OT-21 | testy autoryzacji i audytu |

### 10.2 Uruchomienie produkcyjne (dawna Faza 3)

| ID | Zadanie | Prio | Status | Zależy od |
|---|---|---|---|---|
| OT-30 | Pisemna akceptacja modelu OwlTips przez Stripe | P0 dla startu | CZEKA NA OPERATORA (kontakt właściciela) | — |
| OT-31 | Pisemna akceptacja w KYB CoinGate | P0 dla startu | CZEKA NA OPERATORA | — |
| OT-32 | Regulamin, polityka prywatności i zwrotów, zgoda na natychmiastowe dostarczenie, VAT/ceny brutto | P0 dla startu | CZEKA NA DECYZJĘ (D-8, D-9, prawnik) | — |
| OT-33 | Klucze produkcyjne, webhooki produkcyjne, smoke test jedną realną płatnością i zwrotem | P0 dla startu | ODŁOŻONE | OT-01, OT-30…32, Faza 2 |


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
