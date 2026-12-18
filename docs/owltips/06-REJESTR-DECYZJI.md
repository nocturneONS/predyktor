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
| OT-ADR-08 | 18.12.2026 | Dane Premium usunięte z publicznych plików strony (A-01). | warunek sensu Premium | właściciel („rób wszystko”, 13:35) | przyjęta, wdrożona (#278, #279, www #153) |
| OT-ADR-09 | 18.12.2026 | D-1…D-4 z dokumentu 02 przyjęte zgodnie z rekomendacją: zakres Free z tabeli uprawnień, historia i statystyki dla anonimów, typy Premium w historii po rozliczeniu, metodologia skuteczności (trafność bez zwrotów, zysk i yield przy stałej stawce 1 j. na kursie publikacji). | wiarygodność i realna wartość Free | właściciel („rób wszystko”, 13:35) | przyjęta, D-2…D-4 wdrożone (#280, www #155) |
| OT-ADR-10 | 18.12.2026 | Płatności (Stripe, CoinGate, zamówienia, subskrypcje, panel konta) przeniesione na koniec planu jako Etap 10; nie wdrażane teraz. D-5…D-9 (łączenie zakupów, zwroty, odnowienia, VAT, zgoda konsumencka) wracają razem z Etapem 10. | priorytet: integralność danych i produktu przed monetyzacją | właściciel (13:35) | przyjęta |
| OT-ADR-11 | 18.12.2026 | Strategie „Zeus”: Free widzi 3 najbliższe typy strategii, Premium wszystkie (ta sama zasada co dzienne typy Free). | wcześniej wszystkie były w publicznym pliku | wdrożone (#278), do potwierdzenia przez właściciela | wdrożona |
| OT-ADR-12 | 18.12.2026 | Value: publikacja typów Value zablokowana w API do zatwierdzenia metodologii (przełącznik `ENABLE_VALUE_TIPS`). | brak zwalidowanej reguły Value (A-09) | wdrożone (#280) | wdrożona |
| OT-ADR-13 | 18.12.2026 | Zostajemy na darmowym planie GitHub. Repozytoria stają się prywatne w styczniu 2027 (w grudniu wyczerpany limit Actions). Strona przenosi się z GitHub Pages na Cloudflare Pages pod domeną owltips.app. | GitHub Pages na planie Free nie obsługuje prywatnych repozytoriów; Cloudflare już obsługuje domenę | właściciel (14:12) | przyjęta, w toku (OT-04) |
