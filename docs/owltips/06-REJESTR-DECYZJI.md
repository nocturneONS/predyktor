# OwlTips — rejestr decyzji (produkt, plany, płatności)

Format zgodny z kartą ADR planu głównego: data, kontekst, decyzja, uzasadnienie, skutki, zatwierdzający, status.

| ID | Data | Decyzja | Uzasadnienie / skutki | Zatwierdził | Status |
|---|---|---|---|---|---|
| OT-ADR-01 | 18.12.2026 | Nazwa marki dla użytkowników: **OwlTips** (zamiast PREDYKTOR). Nazwy techniczne (repo, Workery, bazy) bez zmian do osobnej decyzji. | spójna komunikacja; bez ryzyka migracji infrastruktury | właściciel | przyjęta |
| OT-ADR-02 | 18.12.2026 | Cennik: 7 dni $9.99 (jednorazowo), miesiąc $19.99, rok $119.99 (subskrypcje Stripe), Lifetime $199.00 (jednorazowo); bez triali, rabatów i kodów. | zgodnie z briefem; zmiana tylko za zgodą właściciela | właściciel | przyjęta |
| OT-ADR-03 | 18.12.2026 | Operatorzy: Stripe (karty, Apple/Google Pay, subskrypcje) i CoinGate (krypto, jednorazowo, wszystkie 4 plany). Produkcja dopiero po pisemnej akceptacji modelu. | ryzyko klasyfikacji jako działalność związana z zakładami (dok. 04) | właściciel | przyjęta, warunkowo |
| OT-ADR-04 | 18.12.2026 | Jedno źródło prawdy uprawnień: `app_private.user_entitlements`, ustawiane wyłącznie przez `recompute_entitlement()` z grantów; operatorzy tylko przez wspólny model zamówień i zdarzeń. | wymiana operatora bez zmian w uprawnieniach; brak podwójnych przyznań | właściciel (brief) | przyjęta |
| OT-ADR-05 | 18.12.2026 | Historia rozliczonych typów dostępna dla Free i Premium, kompletna, z przegranymi, bez limitu czasu. | wiarygodność | właściciel | przyjęta |
| OT-ADR-06 | 18.12.2026 | Strategic Value i analiza AI: docelowo Premium, niewidoczne do walidacji metodologii i akceptacji właściciela. | brak atrap i fikcyjnych wyników | właściciel | przyjęta |
| OT-ADR-07 | 18.12.2026 | Typ po publikacji niezmienny; korekty tylko jako wersjonowane rewizje z powodem; dozwolone przejścia statusów egzekwuje baza. | integralność historii | właściciel (brief), wdrożone PR #276 | przyjęta, wdrożona |
| OT-ADR-08 | — | Dane Premium usunięte z publicznych plików strony (A-01) przed jakąkolwiek sprzedażą. | warunek sensu Premium | — | proponowana |
| OT-ADR-09 | — | D-1…D-9 z dokumentu 02 (zakres Free, historia dla anonimów, typy Premium w historii, metodologia skuteczności, łączenie zakupów, zwroty, nieudane odnowienie, VAT/ceny, zgoda konsumencka) | rekomendacje w dok. 02 pkt 8 | — | proponowane |
