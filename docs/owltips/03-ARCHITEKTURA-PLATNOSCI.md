# OwlTips — architektura płatności, zamówień, transakcji i uprawnień

> **Uwaga (18.12.2026):** kierunek płatności zmieniony decyzjami OT-ADR-14/15 — kryptowaluty (Crypto-Only) + PayPal, patrz `07-PLATNOSCI-KRYPTO-PAYPAL.md`. Opis Stripe/CoinGate poniżej zostaje jako materiał porównawczy; model zamówień, grantów i `user_entitlements` nadal obowiązuje.

Wersja robocza 1.0, 18.12.2026. Stan: **projekt, nic z tego nie jest jeszcze w kodzie** (audyt A-02).
Produkcyjne płatności nie zostaną uruchomione przed pisemnym potwierdzeniem operatorów (dok. 04).

## 1. Zasada: jeden model, wielu operatorów

```
 przeglądarka ──► User API: POST /billing/checkout {product}  ──► billing.orders (pending, cena z katalogu)
                                   │                                     │
                                   └─► PaymentProvider.createCheckout ───┘──► URL checkoutu Stripe / CoinGate
 operator ──► Billing Worker: POST /webhooks/{stripe|coingate}
                 1. weryfikacja autentyczności (podpis / token + IP + ponowny odczyt zamówienia z API)
                 2. billing.payment_events (unikalny id zdarzenia → duplikat = brak efektu)
                 3. mapowanie na wspólny status transakcji
                 4. jedna transakcja DB: billing.transactions + billing.entitlement_grants
                 5. app_private.recompute_entitlement(user) → app_private.user_entitlements
                 6. audyt + identyfikator korelacyjny w logach
 User API / public API ──► czytają wyłącznie app_private.user_entitlements (bez zmian w logice dostępu)
```

- Operator nigdy nie decyduje o dostępie bezpośrednio; dostęp wynika z grantów i jednej funkcji przeliczającej.
- Przekierowanie „success” z checkoutu nie przyznaje niczego; strona tylko odpytuje status zamówienia.
- Interfejs `PaymentProvider` (TypeScript): `createCheckout(order)`, `verifyWebhook(request)`, `parseEvent(raw)` → zdarzenie
  wspólne (`payment.succeeded`, `payment.failed`, `payment.expired`, `refund.full`, `refund.partial`, `subscription.renewed`,
  `subscription.renewal_failed`, `subscription.cancel_scheduled`, `subscription.ended`, `dispute.opened`, `dispute.closed`),
  `fetchOrderStatus(ref)`. Dodanie operatora = nowa implementacja, bez zmian w tabelach i w uprawnieniach.

## 2. Model danych (nowy schemat `billing`)

| Tabela | Kluczowe kolumny | Zasady |
|---|---|---|
| `billing.products` | `code` PK (`premium_7d`, `premium_monthly`, `premium_yearly`, `premium_lifetime`), `name`, `price_minor` (999/1999/11999/19900), `currency` = `USD`, `period` (`P7D`/`P1M`/`P1Y`/NULL=lifetime), `stripe_mode` (`payment`/`subscription`), `active`, `version` | ceny zmienia tylko migracja zatwierdzona przez właściciela; zamówienie kopiuje cenę |
| `billing.orders` | `id` uuid, `user_id`, `product_code`, `price_minor`, `currency`, `provider` (`stripe`/`coingate`/`admin`), `provider_ref`, `status` (`pending`,`paid`,`failed`,`expired`,`cancelled`,`refunded`,`partially_refunded`,`disputed`), `idempotency_key` UNIQUE, `correlation_id`, `created_at`, `expires_at`, `paid_at` | jedno otwarte zamówienie na użytkownika+produkt w danej chwili (unikalny indeks częściowy) |
| `billing.payment_events` | `provider`, `provider_event_id` (UNIQUE z `provider`), `event_type`, `order_id`, `received_at`, `processed_at`, `outcome` (`applied`,`duplicate`,`ignored`,`rejected`), `payload_sha256`, `payload_min` (bez danych kart) | każdy webhook zapisany raz; przetwarzanie w tej samej transakcji co skutki |
| `billing.transactions` | `id`, `order_id`, `provider_payment_id` UNIQUE, `kind` (`charge`,`renewal`,`refund`,`chargeback`), `amount_minor`, `currency`, `status`, `occurred_at` (czas operatora) | historia kwot; niedopłata/nadpłata jako `amount_minor` ≠ cena + status |
| `billing.subscriptions` | `provider_subscription_id` UNIQUE, `user_id`, `product_code`, `status` (`active`,`past_due`,`cancel_scheduled`,`ended`), `current_period_end`, `cancel_at_period_end`, `last_event_at` | tylko Stripe; zdarzenie starsze niż `last_event_at` nie cofa stanu |
| `billing.entitlement_grants` | `id`, `user_id`, `source` (`order`,`subscription`,`admin`), `source_ref`, `starts_at`, `ends_at` (NULL = lifetime), `revoked_at`, `revoke_reason`, `created_by` | append-only (poza ustawieniem `revoked_at`); grant na zamówienie unikalny (`source`,`source_ref`) — nie da się przyznać dwa razy |
| `billing.audit_log` | `actor` (użytkownik/admin/system), `action`, `target`, `before`, `after`, `reason`, `correlation_id`, `at` | każda operacja admina i każda zmiana uprawnień |

`app_private.user_entitlements` zostaje jedynym źródłem prawdy odczytywanym przez API. Ustawia go wyłącznie funkcja
`app_private.recompute_entitlement(user_id)`: Premium, jeśli istnieje grant aktywny teraz; `valid_until` = najdalszy
`ends_at` ciągłego łańcucha grantów (NULL przy lifetime); `source` = źródło najdłuższego grantu. Wołana w każdej
transakcji zmieniającej granty oraz cyklicznie (wygasanie jest i tak liczone przy odczycie z `valid_until`).

Rozszerzenie CHECK `user_entitlements.source` o wartości `order`/`lifetime` nie jest potrzebne — szczegół jest w grantach.

## 3. Reguły biznesowe w kodzie (wartości z polityki, D-5…D-7 do zatwierdzenia)

| Zdarzenie | Efekt |
|---|---|
| Zakup jednorazowy (7 dni / miesiąc / rok przez CoinGate) | grant `starts_at` = max(teraz, koniec obecnego Premium), `ends_at` = start + okres (D-5) |
| Lifetime | grant bez końca; kolejne zakupy niepotrzebne (checkout odmawia, gdy lifetime aktywny) |
| Subskrypcja Stripe: pierwsza płatność / odnowienie (`invoice.paid`) | grant do `current_period_end` z faktury; to samo zdarzenie drugi raz = duplikat |
| Nieudane odnowienie | status `past_due`; dostęp do końca opłaconego okresu (D-7) |
| Anulowanie | `cancel_at_period_end`; dostęp do końca okresu |
| Zwrot pełny | grant zamówienia odwołany (`revoked_at`), przeliczenie (D-6) |
| Zwrot częściowy | transakcja `partially_refunded`, dostęp bez zmian (D-6) |
| Chargeback / spór | grant zawieszony do rozstrzygnięcia (D-6) |
| CoinGate: niedopłata | brak grantu; zamówienie do obsługi admina |
| CoinGate: nadpłata | grant normalnie; nadwyżka oznaczona do zwrotu ręcznego |
| CoinGate: wygaśnięcie faktury | `expired`; płatność po wygaśnięciu („settled manually”) obsługuje admin |
| Admin: nadanie / odebranie | grant `source=admin` z powodem; odebranie = `revoked_at`; zawsze audyt |

## 4. Integracja Stripe (Checkout + Billing)

- Produkty/ceny w Stripe tworzone z `billing.products` (lookup key = `code`); `premium_7d` i `premium_lifetime` w trybie
  `payment`, `premium_monthly` i `premium_yearly` w trybie `subscription`.
- Checkout Session: `client_reference_id` = `orders.id`, `metadata.order_id`, `metadata.user_id`, adres e-mail z konta;
  Apple Pay/Google Pay przez Checkout, jeśli konto je obsługuje.
- Webhooki (endpoint w Billing Worker): weryfikacja `Stripe-Signature` (HMAC SHA-256, tolerancja czasu 5 min, Web Crypto w Workerze);
  zdarzenia: `checkout.session.completed` (tylko gdy `payment_status=paid`), `checkout.session.async_payment_succeeded|failed`,
  `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated|deleted`,
  `charge.refunded`, `charge.dispute.created|closed`.
- Anulowanie: Stripe Customer Portal (link z panelu konta).
- Staging: tryb testowy Stripe, osobne klucze i sekret webhooka w sekretach Workera stagingu.
- Dane kart nie trafiają do OwlTips (Checkout hostowany przez Stripe).

## 5. Integracja CoinGate (zamówienia jednorazowe)

- `POST /v2/orders`: `order_id` = `orders.id`, `price_amount`, `price_currency=USD`, `callback_url` z jednorazowym tokenem
  (w bazie tylko jego skrót), `success_url`, `cancel_url`, `purchaser_email`.
- Callback: (1) adres IP z listy CoinGate (`/v2/ips-v4`, odświeżana), (2) zgodność tokenu, (3) **ponowny odczyt zamówienia
  przez API** i decyzja wyłącznie na podstawie odczytanego statusu i kwoty — zgodnie z zaleceniem CoinGate.
- Statusy CoinGate → wspólne: `new`/`pending`/`confirming` → `pending`; `paid` → `payment.succeeded`; `invalid` → `failed`;
  `expired` → `expired`; `canceled` → `cancelled`; `refunded` → `refund.full`; `partially_refunded` → `refund.partial`
  (do potwierdzenia na aktualnej liście statusów API v2 w sandboxie).
- Odpowiedź 200 szybko; CoinGate ponawia do 40 razy — idempotencja przez `payment_events`.
- Sandbox: `api-sandbox.coingate.com`.

## 6. API (nowe trasy)

| Trasa | Kto | Opis |
|---|---|---|
| `GET /billing/products` | wszyscy | katalog z cenami (z bazy) |
| `POST /billing/checkout` | zalogowany | `{product_code, provider, idempotency_key}` → `{order_id, checkout_url}`; odmowa przy aktywnym lifetime |
| `GET /billing/orders/:id` | właściciel zamówienia | status (strona powrotu odpytuje) — zapytanie zawsze z `user_id = auth.uid` (ochrona IDOR) |
| `GET /me/billing` | zalogowany | plan, okres, źródło, subskrypcja, transakcje, link do portalu Stripe |
| `POST /webhooks/stripe`, `POST /webhooks/coingate` | operator | Billing Worker, osobny login DB z prawami tylko do `billing` i funkcji przeliczającej |
| `GET /admin/billing/users/:id`, `GET /admin/billing/orders?status=` | admin | podgląd planu, grantów, zamówień, transakcji, zdarzeń |
| `POST /admin/billing/users/:id/grants`, `POST /admin/billing/grants/:id/revoke` | admin | ręczne nadanie/odebranie z powodem, audyt |
| `POST /admin/billing/orders/:id/resolve` | admin | obsługa niedopłat, płatności po wygaśnięciu, sporów |

## 7. Bezpieczeństwo

- Sekrety (klucze Stripe, sekret webhooka, klucz CoinGate) tylko w sekretach Workerów; nigdy w repo.
- Billing Worker: osobny login DB (`predyktor_billing_api`), bez dostępu do danych analitycznych; User API bez prawa zapisu w `billing`
  poza tworzeniem zamówienia przez funkcję `SECURITY DEFINER`.
- Webhooki: odrzucenie bez poprawnej weryfikacji (400), limit rozmiaru, brak przekierowań, logi z `correlation_id` bez danych osobowych.
- Ochrona IDOR: identyfikator użytkownika zawsze z tokenu, nigdy z parametru.

## 8. Lista migracji DB

| # | Migracja | Zawartość | Zależności |
|---|---|---|---|
| M-1 | `billing_schema_and_products` | schemat `billing`, `products` z 4 produktami (ceny z briefu), role `predyktor_billing_api` | — |
| M-2 | `billing_orders_events_transactions` | `orders`, `payment_events`, `transactions`, `subscriptions`, indeksy unikalne idempotencji | M-1 |
| M-3 | `entitlement_grants_and_recompute` | `entitlement_grants`, `recompute_entitlement()`, migracja istniejących wierszy `user_entitlements` (admin) do grantów `source=admin` | M-1 |
| M-4 | `billing_admin_functions_and_audit` | funkcje admina (nadaj/odbierz/rozwiąż zamówienie), `audit_log`, uprawnienia | M-2, M-3 |
| M-5 | `published_tips_snapshot_contract` | CHECK wymaganych kluczy `publication_snapshot` (kurs, źródło kursu, `canonical_market_id`, linia, wersja modelu/źródła) dla nowych publikacji | — |
| M-6 | `tip_settlement_void_reason` | kolumna `void_reason` (`retirement`,`cancelled`,`walkover`,`other`) w `published_tip_settlements` | — |
| M-7 | `public_tip_history_view` | widok/funkcja historii i statystyk skuteczności (tylko rozliczone/wycofane typy, pola z pkt 7 polityki) dla roli User/Public API | M-5, M-6 |

Każda: najpierw staging, test na tymczasowym Postgresie w CI, potem produkcja w jednej transakcji z `lock_timeout`; rollback w nagłówku.
