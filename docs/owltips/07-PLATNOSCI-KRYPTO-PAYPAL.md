# Etap 10 — Płatności: kryptowaluty + PayPal (odłożone, koniec planu)

Źródło: plan główny v1.9, Etap 10; specyfikacja „Architektura systemu płatności Crypto-Only” i „ANEKS — PayPal Payments” (18.12.2026).

Decyzja właściciela z 18.12.2026: płatności nie są wdrażane na tym etapie; to ostatni etap produktowy planu. Tego samego dnia właściciel wybrał kierunek Crypto-Only: własne przyjmowanie płatności na indywidualne adresy depozytowe, automatyczne wykrywanie wpłat, automatyczne przyznanie Premium i okresowa konsolidacja środków na Master Wallet. Stripe i CoinGate przestają być podstawowym modelem; ich analiza zostaje w docs/owltips/03–04 jako materiał porównawczy. Konkretne sieci, tokeny, portfele, dostawcy, harmonogramy i progi nie są wybrane — wartości przykładowe nie są decyzjami. Implementacja wymaga osobnej zgody właściciela. Aneks z 18.12.2026: drugim oficjalnym kanałem jest PayPal (PayPal Checkout, płatności jednorazowe) — punkty 10.10–10.19. Obie metody korzystają ze wspólnej warstwy zamówień i rozliczeń; user_entitlements pozostaje jedynym źródłem prawdy.


## Część A — kryptowaluty (Crypto-Only)


## 10.1. Model docelowy (zachowany ze specyfikacji właściciela)

- Zasada biznesowa: użytkownik płaci kryptowalutą → system rozpoznaje płatność → automatycznie aktywuje Premium → środki są okresowo konsolidowane na Master Wallet. Bez ręcznego przypisywania wpłat, ręcznej aktywacji Premium i ręcznych przelewów między portfelami.
- Każde zamówienie dostaje własny adres depozytowy. Adres raz przypisany zostaje trwale związany z zamówieniem i nie wraca do puli wolnych adresów, żeby spóźnione wpłaty dało się rozpoznać.
- Adresy z portfela HD: jeden portfel nadrzędny na rodzinę sieci, własny indeks derivation dla każdego adresu, backend wyprowadza adresy z klucza publicznego (watch-only). Klucze prywatne i seed nigdy w frontendzie, backendzie ani w tabelach bazy.
- Moduły z rozdzielonymi uprawnieniami: Payment Monitor (obserwuje sieci, bez kluczy, bez wypłat), Payment Backend (zamówienia, adresy, statusy, Premium), Sweeper (konsolidacja według zatwierdzonych reguł), Gas Management (opłaty sieciowe), Master Wallet (przechowywanie; wypłaty oddzielone od automatycznej obsługi klientów).
- Identyfikacja wpłaty: sieć i chain ID, token lub waluta natywna (kontrakt), adres odbiorcy, kwota, TXID oraz log index (tokeny EVM) albo output index (Bitcoin). Przetwarzanie idempotentne — ta sama wpłata nigdy nie przyznaje Premium dwa razy.
- Kolejny zakup przy aktywnym Premium przedłuża dostęp od daty końca obecnego okresu (Premium do 20.01, zakup miesiąca 10.01 → do 20.02).
- Wyjątki (brak wpłaty, wpłata po terminie, niedopłata, nadpłata, zły token, zła sieć, kilka wpłat, reorganizacja łańcucha, transakcja odrzucona, brak gas, błąd konsolidacji, powtórzone zdarzenie) trafiają do statusu i kolejki obsługi; nic nie jest odrzucane ani gubione.
- user_entitlements pozostaje jedynym źródłem prawdy. Płatności krypto są tylko nową metodą rozliczenia; dostęp nie zależy od bieżącego salda portfela; nie powstaje drugi system Premium.
- Panel administracyjny: adresy (wolne i zajęte), zamówienia oczekujące i opłacone, suma środków, saldo Master Wallet, operacje Sweepera, koszty transakcji, błędy i kolejka ręcznej weryfikacji.

## 10.2. Zgodność z obecną architekturą OwlTips

- Uprawnienia: model pasuje do tego, co działa od Fazy 1 (18.12): Premium powstaje z app_private.entitlement_grants przez recompute_entitlement(). Rozliczone zamówienie to jeden grant ze źródłem „crypto_order” i unikalnym odwołaniem do zamówienia. Przedłużenie to grant zaczynający się w chwili końca obecnego dostępu. Nie trzeba zmieniać user_entitlements.
- Neon PostgreSQL: tabele w osobnym schemacie billing i osobne role — monitor (tylko zapis wykrytych transferów i potwierdzeń), checkout (tworzenie zamówień), rozliczenie (jedna funkcja SECURITY DEFINER, która zmienia status i tworzy grant), sweeper (odczyt adresów, zapis konsolidacji). Idempotencję zapewnia baza: unikalność (chain_id, tx_hash, log_index lub output_index) i jeden grant na zamówienie. Księga zdarzeń tylko dopisywana.
- Cloudflare Workers: wyprowadzanie adresów z klucza publicznego działa w Workerze. Monitorowanie to webhooki dostawcy RPC (z weryfikacją podpisu) plus okresowe uzgadnianie przez Cron Trigger jako zabezpieczenie przed zgubionym webhookiem. Cykl życia zamówienia pasuje do Cloudflare Workflows, które już działają w orchestratorze (czekanie do wygaśnięcia, na potwierdzenia, ponowienia).
- Czego Workery nie powinny robić: podpisywać transakcji. Klucze Sweepera i Master Wallet nie mogą być sekretem zwykłego Workera; potrzebne jest osobne środowisko podpisywania (KMS lub HSM z obsługą secp256k1, portfel sprzętowy, multisig).
- Ograniczenie Neon Free: okno odtwarzania 6 godzin i 1 snapshot to za mało dla księgi finansowej. Bez podnoszenia planu: codzienny eksport schematu billing do prywatnego R2 i przetestowane odtworzenie przed pierwszą płatnością produkcyjną.

## 10.3. Poprawki i doprecyzowania specyfikacji

- Pula adresów: skoro adresy nie wracają do puli, „15 adresów na sieć” jest tylko buforem. Adres można wyprowadzić przy tworzeniu zamówienia z następnego indeksu (sekwencja w bazie), więc pula jest praktycznie nieograniczona i nie wymaga rozszerzania. Zamiast rozmiaru puli trzeba ustawić limit aktywnych zamówień (łącznie i na użytkownika), żeby nikt nie zużywał indeksów masowo.
- Luka indeksów (gap limit): zwykłe portfele odtwarzane z seeda szukają środków tylko do 20 nieużytych adresów z rzędu. Przy wielu wygasłych zamówieniach wpłaty na dalszych indeksach będą w takim portfelu niewidoczne. Baza musi przechowywać najwyższy użyty indeks, a procedura odzyskiwania musi skanować do niego.
- Statusy: lista ze specyfikacji łączy trzy różne obiekty. Proponowane trzy osobne maszyny stanów — zamówienie: pending, partially_paid, confirming, paid, expired, late_payment, overpaid, manual_review, cancelled; transfer: detected, confirming, confirmed, reorged, rejected, wrong_asset, wrong_network; konsolidacja: planned, broadcast, confirmed, failed. Konsolidacja dotyczy salda adresu, nie zamówienia, więc zamówienie nie ma statusu „swept”.
- Kwota: ceny planów są w USD i się nie zmieniają. Dla stablecoinów kwota równa się cenie. Dla aktywów o zmiennym kursie potrzebny jest kurs z zapisanego źródła, zamrożony na czas ważności zamówienia, i tolerancja. Na start rekomenduję tylko stablecoiny (decyzja właściciela, pkt 10.7).
- Subskrypcje: płatność kryptowalutą nie odnawia się sama. Monthly i Yearly stają się jednorazowym zakupem okresu — tak jak było już zatwierdzone dla CoinGate — z przypomnieniem e-mailem przed końcem okresu. Lifetime: przy aktywnym Lifetime kolejny zakup jest zablokowany.
- Definicja okresu do ustalenia: miesiąc kalendarzowy (jak w przykładzie 20.01 → 20.02) czy 30 dni; analogicznie 7 dni i rok.
- Niedopłata i kilka wpłat: sumować potwierdzone wpłaty na adres zamówienia; zamówienie jest opłacone, gdy suma osiąga kwotę pomniejszoną o tolerancję (np. na prowizje giełd). Tolerancja i polityka nadpłat do ustalenia.
- Wpłata po terminie: dla stablecoinów można rozliczyć automatycznie po pierwotnej cenie; dla aktywów zmiennych — ręczna weryfikacja.
- Zła sieć EVM: ten sam adres istnieje w każdej sieci EVM. Przy adresach z kluczem prywatnym (wariant A niżej) środki z innej sieci EVM da się odzyskać ręcznie; przy adresach-kontraktach (wariant B) tylko wtedy, gdy ten sam kontrakt można wdrożyć pod tym samym adresem w tamtej sieci. To kryterium wyboru wariantu.
- Zwroty: zwrot na adres nadawcy jest ryzykowny (często to adres giełdy, nie użytkownika). Potrzebna polityka: adres zwrotu podany i potwierdzony przez użytkownika, zwrot ręczny z Master Wallet, zapis w księdze.
- Zamrożenia stablecoinów: emitenci USDT i USDC mogą zablokować środki na adresie. Środki nie powinny długo leżeć na adresach depozytowych. Sprawdzanie adresu nadawcy na listach sankcyjnych przed przyznaniem Premium — do decyzji prawnej.
- Podszywanie się pod adres (address poisoning): pełny adres i kod QR tylko w bieżącym zamówieniu; komunikat, żeby nie kopiować adresu z historii portfela.
- Potwierdzenia: wymagana liczba w konfiguracji każdej sieci (np. Ethereum — blok sfinalizowany, ok. 13 minut; Bitcoin 1–3 potwierdzenia; TRON — blok zatwierdzony). Użytkownik widzi „potwierdzanie”, Premium dopiero po rozliczeniu. Reorganizacja po przyznaniu Premium nie cofa go automatycznie — trafia do ręcznej weryfikacji (do decyzji).

## 10.4. Warianty przyjmowania i konsolidacji — porównanie

| Wariant | Bezpieczeństwo | Koszty | Złożoność |
|---|---|---|---|
| A. Adres HD z kluczem prywatnym na zamówienie + Sweeper + Gas Management (jak w specyfikacji) | Sweeper musi mieć dostęp do kluczy wszystkich adresów depozytowych (seed w środowisku podpisywania). Wyciek = utrata środków na wszystkich adresach. | Przeniesienie tokena wymaga najpierw doładowania gas (dwie transakcje). Na Ethereum L1 koszt może być porównywalny z ceną planu 7 dni; na sieciach L2 zwykle centy; na TRON bez zastakowanej energii kilka USD za transfer USDT. | Średnia. Znany wzorzec, ale Gas Management to osobny, ryzykowny moduł. |
| B. Adres-kontrakt (CREATE2) na zamówienie, sieci EVM | Adres depozytowy nie ma klucza prywatnego. Środki może przenieść tylko kontrakt i wyłącznie na Master Wallet. Klucz Sweepera płaci tylko gas i nie może wysłać środków gdzie indziej. | Bez doładowań gas. Jedna transakcja wdraża mini-kontrakt i przenosi środki (drożej niż zwykły transfer, ale bez drugiej transakcji); można łączyć wiele adresów w jednej transakcji. | Wymaga audytu kontraktu. Tylko sieci EVM. Zła sieć — patrz 10.3. |
| C. Własny, samodzielnie hostowany procesor (np. BTCPay Server dla Bitcoina) | Niekustodialny, watch-only z klucza publicznego; środki trafiają od razu do portfela właściciela, Sweeper dla BTC zbędny. | Koszt własnego serwera (poza Cloudflare), bez prowizji. | Niska dla Bitcoina; integracja webhookiem z Payment Backend. Stablecoiny EVM obsługiwane słabiej. |
| D. Dostawca kustodialny lub MPC (np. Fireblocks, BitGo) | Klucze u dostawcy w MPC/HSM, polityki wypłat. | Opłaty abonamentowe zwykle za wysokie dla obecnej skali, plus prowizje. | Technicznie niska, formalnie wysoka (umowa, weryfikacja firmy); dostawca może odmówić tej branży, tak jak Stripe. |

Rekomendacja do zatwierdzenia: pierwsza wersja — jedna sieć EVM L2 i jeden stablecoin w wariancie B; Master Wallet jako multisig (np. 2 z 3 na portfelach sprzętowych); klucz Sweepera w KMS. Bitcoin ewentualnie później w wariancie C. Wariant A tylko dla sieci, w których B nie działa (np. TRON), wtedy z progiem opłacalności i limitem salda na adresie. Nie zmieniam modelu ze specyfikacji bez zgody — to porównanie jest podstawą decyzji, nie decyzją.


## 10.5. Podział modułów na obecnej platformie

- Checkout (user-api, Worker): POST /billing/orders (plan, sieć, aktywo) zwraca zamówienie, adres, kwotę, sieć i termin; GET /billing/orders/:id zwraca status do odświeżania strony. Tylko zalogowani; limit aktywnych zamówień.
- Payment Monitor (nowy Worker): webhook dostawcy RPC i Cron Trigger uzgadniający; zapisuje transfery i potwierdzenia. Bez kluczy i bez prawa tworzenia grantów.
- Rozliczenie: funkcja billing.settle_order wywoływana przez Workflow zamówienia; sprawdza sumę wpłat, potwierdzenia i status, tworzy grant; idempotentna.
- Sweeper (osobne środowisko podpisywania, nie user-api): planuje konsolidacje według progów i harmonogramu z konfiguracji każdej sieci i tokena, podpisuje przez KMS, zapisuje TXID, kwotę, aktywo, sieć, adresy, koszt i status; nie konsoliduje adresu z nierozstrzygniętą operacją.
- Gas Management (tylko wariant A): budżet gas, próg opłacalności, raport kosztów, alerty.
- Master Wallet: multisig poza automatem; wypłaty ręczne, oddzielone od obsługi klientów.
- Panel administracyjny w /platforma (rola admin) według listy z 10.1 oraz codzienne uzgodnienie sald z łańcucha z księgą, z alertem przy niezgodności.
- Potwierdzenie płatności e-mailem — wymaga własnego SMTP (zadanie już na liście).

## 10.6. Ryzyka do oceny przed wdrożeniem

- Prawne i podatkowe (razem z Etapem 9): czy przyjmowanie kryptowalut za własne usługi wymaga rejestracji lub licencji (MiCA, polski rejestr działalności w zakresie walut wirtualnych); VAT od usług cyfrowych dla konsumentów z UE (cena brutto, OSS); przychód w PLN według kursu z dnia wpłaty i dokumentowanie źródła kursu; faktury; prawo odstąpienia od umowy przy treściach cyfrowych. Wymaga potwierdzenia przez prawnika i księgowego — plan nie zakłada odpowiedzi.
- Biznesowe: płatność wyłącznie krypto zawęża grono kupujących i wymaga od użytkownika wyboru sieci i portfela. Stripe/CoinGate pozostają opisane jako możliwe uzupełnienie, nie jako plan.
- Operacyjne: utrata seeda Master Wallet oznacza utratę środków; w wariancie A wyciek klucza Sweepera oznacza utratę środków na wszystkich adresach depozytowych. Kopie seeda offline w dwóch miejscach i test odtworzenia przed produkcją.
- Dostawca RPC: awaria opóźnia aktywacje. Drugi dostawca albo uzgadnianie z innego źródła.
- Neon Free: patrz 10.2 — kopia księgi poza Neon.

## 10.7. Decyzje właściciela (nie podejmuję ich samodzielnie)

1. Konkretne blockchainy.
2. Akceptowane tokeny.
3. Tylko stablecoiny czy także waluty natywne.
4. Technologia adresów depozytowych (warianty A–D).
5. Przechowywanie i podpisywanie transakcji.
6. Dostawca RPC i monitoringu.
7. Początkowa liczba adresów (przy wyprowadzaniu na żądanie może być zbędna).
8. Harmonogram i progi Sweepera.
9. Sposób finansowania gas.
10. Rozwiązanie dla Master Wallet.
11. Z przeglądu: definicja okresów (miesiąc kalendarzowy czy 30 dni).
12. Z przeglądu: tolerancja niedopłaty, polityka nadpłat i zwrotów.
13. Z przeglądu: wpłaty po terminie przy aktywach zmiennych; reakcja na reorganizację po przyznaniu Premium.
14. Z przeglądu: sprawdzanie sankcji; czy Stripe/CoinGate zostają jako opcja uzupełniająca.

## 10.8. Kolejność wdrażania (po osobnej zgodzie)

- Krok 1 — decyzje z 10.7 i ocena prawno-podatkowa; bez kodu.
- Krok 2 — schemat billing na stagingu: zamówienia, adresy, transfery, zdarzenia, konsolidacje, portfele (bez kluczy), role, funkcja rozliczenia z grantem. Testy idempotencji, przedłużania, niedopłat, kilku wpłat i wpłat po terminie na symulowanych transferach.
- Krok 3 — Payment Monitor na sieci testowej: webhooki i uzgadnianie, potwierdzenia, symulacja reorganizacji, zła sieć i zły token.
- Krok 4 — checkout i ekran płatności (sieć, adres, QR, kwota, termin, status) na stagingu.
- Krok 5 — Sweeper i Master Wallet na sieci testowej: podpisywanie w KMS, multisig, progi, blokada podwójnej konsolidacji, alerty; test odtworzenia z seeda, także indeksów powyżej luki 20.
- Krok 6 — pilot produkcyjny: jedna sieć, jeden stablecoin, niski limit aktywnych zamówień i maksymalne saldo na adres, codzienny przegląd księgi; płatności testowe właściciela we wszystkich scenariuszach z 10.3.
- Krok 7 — kolejne sieci i tokeny według tej samej procedury.

## 10.9. Definition of Done

- Opłacone zamówienie na produkcji automatycznie przyznaje Premium po wymaganej liczbie potwierdzeń; powtórne przetworzenie tej samej wpłaty niczego nie zmienia (test).
- Każdy wyjątek z 10.1 ma test i kończy się określonym statusem; żadna wpłata nie znika.
- Przedłużenie aktywnego Premium liczy się od końca obecnego okresu (test).
- Żaden Worker obsługujący użytkowników nie ma dostępu do kluczy prywatnych ani seeda (przegląd sekretów); Payment Monitor nie może tworzyć grantów (test uprawnień).
- Każda konsolidacja ma zapisany TXID, kwotę, aktywo, sieć, adresy, koszt i status; salda z łańcucha zgadzają się z księgą (codzienne uzgodnienie z alertem).
- Kopia księgi poza Neon i przetestowane odtworzenie seeda.
- Ocena prawno-podatkowa zakończona, regulamin z sekcją o płatnościach krypto opublikowany przed pierwszą płatnością produkcyjną.
- Do czasu Etapu 10 Premium nadaje wyłącznie administrator przez audytowane granty (OT-15).

## Część B — PayPal (aneks z 18.12.2026)


## 10.10. Model PayPal (zachowany z aneksu właściciela)

- PayPal to drugi kanał płatności obok kryptowalut, nie osobny system użytkowników ani uprawnień. Docelowo: użytkownik wybiera PayPal → zatwierdza płatność → backend potwierdza rozliczenie → system automatycznie aktywuje Premium, bez ręcznego zatwierdzania przez administratora.
- Pierwsza wersja: płatności jednorazowe przez oficjalne PayPal Orders API v2, JavaScript SDK (przycisk), Capture i webhooki. Bez własnego formularza karty.
- Backend sam ustala produkt, cenę, walutę i okres z bazy; nie ufa wartościom z frontendu. Wewnętrzne zamówienie OwlTips jest rekordem nadrzędnym, a zamówienie PayPal niesie jego identyfikator (custom_id, invoice_id).
- Premium tylko po zweryfikowanym rozliczeniu po stronie backendu — nigdy po kliknięciu, zatwierdzeniu, powrocie na stronę ani komunikacie sukcesu we frontendzie. Webhook PAYMENT.CAPTURE.COMPLETED jest potwierdzeniem; nie każdy webhook oznacza zapłatę.
- Webhooki: dedykowany endpoint, weryfikacja podpisu oficjalnym mechanizmem PayPal, unikalny identyfikator zdarzenia, sprawdzenie zamówienia, kwoty, waluty i statusu, przetwarzanie idempotentne; zdarzenia mogą przyjść wielokrotnie i w innej kolejności.
- Kolejny zakup przedłuża aktywne Premium od daty jego wygaśnięcia. Zwroty, częściowe zwroty, cofnięcia i spory zapisywane w historii; w sprawach spornych decyzja administratora.
- Sandbox i Live jako osobne środowiska; Client ID, Client Secret i Webhook ID wyłącznie w sekretach Cloudflare. Automatyczne subskrypcje (PayPal Subscriptions API) — etap przyszły, architektura ma je umożliwiać.

## 10.11. Warunek operatora — najważniejsze ryzyko PayPal

Zasady PayPal (strona „What gambling activities does PayPal prohibit?”, sprawdzona 18.12.2026) wymieniają wśród przedsięwzięć związanych z hazardem, które PayPal może zakazać: „gambling services, such as handicapping, or providing gambling tips or instructions”. Płatne typy bukmacherskie OwlTips mieszczą się dokładnie w tym opisie. Działalność hazardowa jest dopuszczalna tylko u sprzedawców zatwierdzonych przez PayPal.

- Przed jakąkolwiek płatnością Live wymagana jest pisemna zgoda PayPal na model OwlTips (zgodnie z zasadą briefu: bez produkcyjnych płatności przed akceptacją operatora). Bez niej grozi ograniczenie konta i wstrzymanie środków.
- Zgłoszenie do PayPal powinno opisywać model wprost: informacje i analizy, brak przyjmowania zakładów, brak nagród, publiczna historia skuteczności, ograniczenie wieku 18+.
- Ochrona sprzedawcy dla treści cyfrowych działa tylko przy dowodzie dostarczenia. OwlTips musi zapisywać dowody: datę przyznania Premium, logowania i wyświetlenia treści Premium w okresie — na potrzeby sporów.
- Prace sandboxowe mogą ruszyć przed decyzją PayPal; wdrożenie Live nie.

## 10.12. Poprawki i doprecyzowania aneksu

- Plany: aneks podaje przykładowo 30, 90 lub 365 dni, a zatwierdzony cennik to 7 Days $9.99, Monthly $19.99, Yearly $119.99 i Lifetime $199.00. Przyjmuję zatwierdzony cennik; dodanie planu 90 dni wymagałoby osobnej decyzji właściciela. Monthly i Yearly w PayPal są na start jednorazowym zakupem okresu (jak w kryptowalutach).
- Waluta: ceny w USD. Do ustalenia, czy PayPal pobiera USD, czy przelicza na PLN/EUR, oraz waluta salda konta biznesowego (koszty przewalutowania).
- Capture: odpowiedź Capture może mieć status COMPLETED albo PENDING (np. przegląd po stronie PayPal). Przy COMPLETED backend rozlicza od razu po sprawdzeniu kwoty, waluty i custom_id; przy PENDING czeka na PAYMENT.CAPTURE.COMPLETED albo odmowę. Rozliczenie z odpowiedzi Capture i z webhooka trafia do tej samej idempotentnej funkcji.
- Statusy: aneks łączy zamówienie i transakcję. Zamówienie OwlTips ma wspólne statusy dla obu metod (created, pending, approved, processing, paid, failed, cancelled, expired, refunded, partially_refunded, disputed, reversed, manual_review); statusy PayPal (zamówienie, capture, refund, dispute) zapisywane osobno i mapowane według rzeczywistych odpowiedzi API.
- Brak webhooka: okresowe uzgadnianie (Cron Trigger) zamówień w stanie approved/processing przez GET zamówienia w PayPal API.
- Wielokrotne kliknięcie: jedno otwarte zamówienie na użytkownika i plan; ponowne żądanie zwraca istniejące zamówienie. PayPal-Request-Id przy tworzeniu i Capture wyprowadzony z identyfikatora zamówienia OwlTips.

## 10.13. Zwroty i spory — polityka do decyzji właściciela

- Pełny zwrot przed aktywacją: zamówienie refunded, bez grantu.
- Pełny zwrot po aktywacji: propozycja — odebranie grantu tego zamówienia (recompute_entitlement), inne okresy użytkownika bez zmian.
- Częściowy zwrot: propozycja — Premium zostaje, zapis w historii; decyzja administratora, czy skrócić okres.
- Cofnięcie płatności (reversal) lub przegrany spór: odebranie grantu tego zamówienia.
- Spór otwarty: propozycja — Premium zostaje do rozstrzygnięcia, zamówienie disputed w kolejce administratora z dowodami dostarczenia.
- Każda zmiana uprawnień z powodu zwrotu lub sporu przechodzi przez audytowane granty z powodem (jak admin_revoke_premium).

## 10.14. Dane w Neon PostgreSQL

- Wspólna tabela zamówień w schemacie billing (nie osobna dla każdej metody): payment_provider (crypto lub paypal), provider_order_id, provider_payment_id, produkt, kwota i waluta skopiowane z cennika w chwili zamówienia, status, created_at, paid_at.
- PayPal: paypal_webhook_events z unikalnym paypal_event_id, typem, resource_id, ograniczonym zestawem danych (bez zbędnych danych osobowych płatnika), statusem weryfikacji i przetwarzania; paypal_captures i paypal_refunds, bo jedno zamówienie może mieć kilka operacji finansowych; disputes jako zdarzenia z historią.
- Unikalność: provider_order_id, capture id, refund id i paypal_event_id. Jeden grant na zamówienie. Druga tabela uprawnień nie powstaje.
- Role: checkout (tworzy zamówienia), webhook PayPal (zapisuje zdarzenia), rozliczenie (jedna funkcja SECURITY DEFINER tworząca lub odbierająca grant).

## 10.15. Zgodność z Cloudflare Workers

- Orders API i Capture to zwykłe wywołania REST przez fetch; token OAuth PayPal pobierany z Client ID i Secret i przechowywany w pamięci do wygaśnięcia. Oficjalny SDK serwerowy nie jest potrzebny.
- Weryfikacja webhooka: wywołanie PayPal verify-webhook-signature z nagłówkami zdarzenia i Webhook ID, na surowej treści żądania; endpoint odrzuca niezweryfikowane zdarzenia i nic nie rozlicza bez weryfikacji.
- Przycisk PayPal ładuje JavaScript SDK PayPal ze strony; trzeba dopuścić domeny PayPal w polityce bezpieczeństwa treści strony.
- Wszystko mieści się w user-api albo w osobnym Workerze płatności; nie są potrzebne klucze prywatne, więc PayPal nie wymaga osobnego środowiska podpisywania jak kryptowaluty.

## 10.16. Subskrypcje PayPal — etap przyszły

- Architektura zostawia miejsce na tabelę subskrypcji i zdarzenia BILLING.SUBSCRIPTION.* oraz PAYMENT.SALE.COMPLETED.
- Premium przedłużane dopiero po rozliczeniu kolejnej płatności (nowy grant na okres). Anulowanie subskrypcji nie odbiera opłaconego okresu. Nieudane pobranie i okres karencji — do decyzji przy uruchomieniu.

## Część C — wspólna architektura i wdrożenie


## 10.17. Payment Core dla kryptowalut i PayPal

- Payment Core (schemat billing + funkcja rozliczenia): wspólne zamówienia, statusy, historia i rozliczenie.
- Crypto Payment Provider i Crypto Sweeper (Część A) oraz PayPal Payment Provider (Część B) przekazują do Payment Core ustandaryzowany zapis płatności: zamówienie, dostawca, identyfikator operacji, kwota, waluta lub aktywo, status, czas.
- Entitlement Service to istniejący mechanizm grantów i recompute_entitlement(); obie metody tworzą i odbierają wyłącznie granty.
- Payment Reconciliation: codzienne uzgodnienie zamówień z PayPal API i z łańcuchem, z alertem przy niezgodności.
- Panel administracyjny w /platforma: zamówienia obu metod z identyfikatorami zewnętrznymi, kwotami, walutami, statusami, datami, zwrotami, sporami, błędami webhooków i kolejką niezgodności; każda operacja powiązana z użytkownikiem i zamówieniem.
- Kolejny dostawca płatności będzie dodaniem providera, bez zmian w systemie Premium.

## 10.18. Dodatkowe decyzje właściciela dla PayPal

1. Wysłanie zapytania do PayPal o akceptację modelu OwlTips i warunek startu Live.
2. Waluta rozliczenia i konto biznesowe PayPal.
3. Polityka zwrotów i sporów (10.13).
4. Czy Monthly i Yearly mają być od razu subskrypcjami PayPal, czy najpierw zakupem jednorazowym.
5. Kolejność kanałów: który uruchamiać pierwszy.

## 10.19. Kolejność wdrażania i Definition of Done (obie metody)

Proponuję zacząć od wspólnego Payment Core, a potem PayPal w sandboxie, bo nie wymaga kluczy ani monitorowania blockchaina, a sprawdza całą ścieżkę zamówienie → rozliczenie → grant. Kroki kryptowalutowe z 10.8 idą równolegle według decyzji z 10.7. Ostateczna kolejność należy do właściciela.

- Krok P1 — decyzje z 10.18, zapytanie do PayPal, ocena prawno-podatkowa.
- Krok P2 — Payment Core na stagingu (wspólny z krokiem 2 z 10.8) z testami idempotencji, przedłużania i odbierania grantu.
- Krok P3 — PayPal Sandbox: tworzenie zamówienia, Capture (COMPLETED i PENDING), webhooki z weryfikacją, powtórzone i przestawione zdarzenia, brak webhooka, timeout, zwroty pełne i częściowe, spory.
- Krok P4 — ekran zakupu z przyciskiem PayPal i panel administracyjny na stagingu.
- Krok P5 — Live dopiero po pisemnej zgodzie PayPal: płatność i zwrot testowy właściciela, potem udostępnienie użytkownikom.
Definition of Done dla PayPal:

- Opłacone zamówienie automatycznie przyznaje Premium; powtórzony webhook, powtórzony Capture i podwójne kliknięcie niczego nie zmieniają (testy).
- Zmiana ceny lub okresu w żądaniu frontendu nie ma wpływu na zamówienie (test).
- Niezweryfikowany webhook jest odrzucany i zapisany jako błąd (test).
- Zamówienie bez webhooka zostaje rozliczone przez uzgadnianie (test).
- Zwroty, cofnięcia i spory działają według przyjętej polityki i zmieniają uprawnienia wyłącznie przez audytowane granty (testy).
- Sekrety tylko w Cloudflare; Sandbox i Live rozdzielone; pisemna zgoda PayPal w dokumentacji przed Live.

## 10.20. Dodatkowi pośrednicy do rozpatrzenia: Zeyla (Zyla), QuadraPay, Patreon

Polecenie właściciela z 18.12.2026, 14:58. Lista do oceny, nie decyzja o wdrożeniu. Wybrany pośrednik podłącza się do Payment Core jako kolejny provider (10.17): rozliczenie wyłącznie przez granty i `user_entitlements`.

| Pośrednik | Czym jest (18.12.2026) | Zgodność z modelem OwlTips | Integracja i otwarte pytania |
|---|---|---|---|
| Zeyla (Zyla) | Nie zidentyfikowano jednoznacznie. Możliwe, że chodzi o Zylvie (koszyk dla twórców na Stripe/PayPal) — do potwierdzenia przez właściciela. | Jeśli Zylvie: obowiązują zasady Stripe/PayPal, więc ryzyko operatora zostaje. | Model płatności, webhooki, subskrypcje, waluty, zasady dla treści bukmacherskich, sprzedawca w rozumieniu VAT. |
| QuadraPay | Amerykański broker kont merchant i bramek dla firm wysokiego ryzyka; karty, płatności cykliczne, wiele walut. | Segment wysokiego ryzyka pasuje do OwlTips; typowo rezerwa krocząca, wyższe prowizje, weryfikacja firmy (do potwierdzenia w ofercie). | Bank rozliczeniowy, firma z PL i klienci z UE, 3-D Secure, webhooki, zwroty i chargebacki, koszty. |
| Patreon | Platforma członkostw dla twórców (miesięczne/roczne poziomy). | Zasady zakazują ułatwiania hazardu za pieniądze; „speculation about sports outcomes” dozwolona bez nagród. Płatne typy — szara strefa, potwierdzenie przed startem. | OAuth łączący konta, API i webhooki członkostw → grant na opłacony okres; prowizja platformy, VAT, poziomy vs plany (7 Days i Lifetime). |

Zasada z briefu obowiązuje dla każdego pośrednika: bez płatności produkcyjnych przed pisemną akceptacją operatora.
