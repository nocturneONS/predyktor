# OwlTips — weryfikacja operatorów płatności i kwestie formalne

Stan na 18.12.2026, na podstawie publicznych regulaminów (źródła na końcu). **Żaden z operatorów nie potwierdził
jeszcze akceptacji modelu OwlTips** — to wymaga kontaktu z konta firmy właściciela. Do czasu pisemnego potwierdzenia
płatności działają tylko w trybach testowych.

## 1. Stripe

| Pytanie z briefu | Co mówią dokumenty | Ocena / co trzeba uzyskać |
|---|---|---|
| Płatny dostęp do analiz i prognoz tenisowych | Lista zakazana (akt. 22.09.2026): „Sports forecasting or odds-making **with a monetary or material prize**”, gry losowe, zakłady, konkursy z nagrodą. Brak wzmianki o płatnych typach/analizach bez nagrody. W Japonii zakazane „doradztwo/predykcje dotyczące gier hazardowych”. | Szara strefa: OwlTips nie daje nagród, ale sprzedaje prognozy wykorzystywane do zakładów. Stripe zastrzega ocenę przy aktywacji konta. **Uzyskać pisemną akceptację przez stripe.com/contact przed startem**, z opisem: subskrypcja analiz i prognoz, bez przyjmowania zakładów, bez nagród, bez pośrednictwa w zakładach. |
| Czy to „działalność hazardowa” | FAQ: polityka hazardowa obejmuje działalności podobne do kasyn, gry z nagrodą pieniężną, loterie; legalność lokalna nie oznacza akceptacji Stripe. | jw.; rekomendacja: nie umieszczać linków afiliacyjnych do bukmacherów (zwiększa ryzyko klasyfikacji). |
| Polska firma / JDG | Stripe obsługuje podmioty z Polski (cennik PL). JDG jest możliwa jako „individual/sole proprietor” — do potwierdzenia przy zakładaniu konta. | potwierdzić w onboardingu |
| KYC/KYB | weryfikacja tożsamości, danych firmy, rachunku do wypłat, opisu działalności i strony (regulamin, polityka zwrotów, kontakt) | przygotować regulamin, politykę prywatności i zwrotów na stronie przed wnioskiem |
| Metody, waluty | karty; Apple Pay/Google Pay przez Checkout; ceny mogą być w USD, wypłaty na rachunek w PLN/EUR (przewalutowanie) | potwierdzić walutę wypłat |
| Prowizje (PL) | karty EEA 1,5% + 1 PLN; karty UK 2,5% + 1 PLN; międzynarodowe 3,25% + 1 PLN; +2% przy przewalutowaniu; Stripe Billing 0,7% wolumenu subskrypcji; spór 90 PLN | przy cenach w USD dla kart EEA prawdopodobnie +2% przewalutowania — do sprawdzenia w panelu |
| API, webhooki, test | pełne API, webhooki z podpisem, tryb testowy, CLI | spełnione |

## 2. CoinGate

| Pytanie z briefu | Co mówią dokumenty | Ocena / co trzeba uzyskać |
|---|---|---|
| Płatny dostęp do analiz i prognoz | Ogólne warunki (obow. od 01.01.2026), pkt 12.1.6: zakaz „gambling, betting, or lottery services without valid authorisation”; pkt 12.1.12: zakaz każdej działalności, która „w ich rozsądnej ocenie” niesie ryzyko prawne, zgodności, reputacyjne lub operacyjne. Typy/prognozy nie są wymienione. | OwlTips nie przyjmuje zakładów, ale klauzula 12.1.12 daje operatorowi swobodę odmowy. **Uzyskać pisemną akceptację w procesie KYB.** |
| Polska firma / JDG | Merchantem może być osoba prawna lub osoba fizyczna z pełną zdolnością prawną, 18+, podmiot zarejestrowany i aktywny (pkt 4). | JDG kwalifikuje się formalnie; potwierdzić |
| KYC/KYB | dokumenty rejestrowe, struktura właścicielska i beneficjenci, opis działalności i źródeł przychodu; weryfikacja osób zarządzających środkami | przygotować wypis CEIDG, opis modelu |
| Kraje kupujących | kupujący spoza listy obsługiwanych krajów nie mogą płacić (pkt 4.1.5, lista na coingate.com/supported-countries) | sprawdzić listę przed startem |
| Niedopłata / nadpłata / wygaśnięcie | dokumentacja: niedopłata zapisywana jako kwota na zamówieniu bez osobnego callbacku; faktura wygasa; płatność po wygaśnięciu „settled manually”; zwroty pełne i częściowe | obsługa w pkt 3 dok. 03 |
| Prowizje, wypłaty | nie potwierdzone w oficjalnych dokumentach podczas tej weryfikacji | uzyskać cennik w ofercie |
| API, webhooki, test | API v2, callbacki z ponawianiem (do 40 prób), lista IP, sandbox; zalecane: token w URL callbacku + weryfikacja IP + ponowny odczyt zamówienia przez API | spełnione |

## 3. Kwestie prawne i podatkowe do potwierdzenia (prawnik / księgowa)

1. **Ustawa o grach hazardowych:** czy pokazywanie nazw i kursów polskich bukmacherów w płatnej usłudze jest reklamą lub
   promocją zakładów (art. 29) i jakie są ograniczenia. Dotyczy też porównania kursów i linków.
2. **Konsument i treści cyfrowe:** prawo odstąpienia 14 dni; utrata prawa wymaga wyraźnej zgody na natychmiastowe
   dostarczenie i potwierdzenia przyjęcia do wiadomości (checkbox w checkoucie, potwierdzenie e-mailem).
3. **Subskrypcje:** jasna informacja o odnowieniu, cenie, okresie i sposobie anulowania przed zakupem i w potwierdzeniu.
4. **VAT:** usługi elektroniczne dla konsumentów z UE — VAT kraju klienta (OSS) po przekroczeniu progu; czy ceny w USD są
   brutto; dokumentowanie sprzedaży (paragon/faktura) dla JDG; rozliczenie przychodu w kryptowalutach.
5. **Regulamin OwlTips:** opis usługi (analizy, nie gwarancja wyniku), zasady Lifetime („w okresie funkcjonowania
   platformy”), zwroty, 18+, odpowiedzialna gra, polityka prywatności (Stripe, CoinGate jako odbiorcy danych).
6. **Zmiana marki:** prawa do nazwy OwlTips i znaku (sprawdzenie w bazach EUIPO/UPRP przed inwestycją w branding).

## Źródła

- Stripe, Prohibited and Restricted Businesses (akt. 22.09.2026): https://stripe.com/legal/restricted-businesses
- Stripe, FAQ listy zakazanej: https://support.stripe.com/questions/prohibited-and-restricted-businesses-list-faqs
- Stripe, cennik PL: https://stripe.com/en-pl/payments/pricing ; Billing: https://stripe.com/en-pl/billing/subscriptions/pricing
- CoinGate, General Terms and Conditions (obow. od 01.01.2026): https://coingate.com/policy/general-terms-and-conditions
- CoinGate, branże wysokiego ryzyka i KYB (akt. 17.08.2026): https://coingate.com/blog/post/crypto-payment-processor-high-risk-business
- CoinGate, callbacki: https://developer.coingate.com/docs/api-callbacks ; zabezpieczenie: https://support.coingate.com/hc/en-us/articles/5327268877852-How-to-make-the-callback-URL-secure ; statusy: https://coingate.com/glossary/order-status
