# OwlTips — polityka Free / Premium, Strategic Value, analiza AI i historia typów

Wersja 1.1, 18.12.2026. D-1…D-4 przyjęte przez właściciela 18.12 (13:35) zgodnie z rekomendacjami poniżej; D-5…D-9
dotyczą płatności i wracają razem z Etapem 10 (płatności odłożone na koniec planu). Oznaczenia:
**[ZATWIERDZONE]** — z briefu właściciela; **[REKOMENDACJA]** — propozycja do zatwierdzenia, nie wdrażać przed akceptacją;
**[STAN]** — tak działa dziś.

## 1. Zasady nadrzędne [ZATWIERDZONE]

1. Free daje realną wartość na prawdziwych danych; nie jest wersją demonstracyjną.
2. Historia rozliczonych typów jest dostępna dla Free i Premium, kompletna, z przegranymi, bez manipulacji.
3. Uprawnienia egzekwuje Worker API; frontend nie jest źródłem prawdy; dane Premium nie trafiają do publicznych plików, snapshotów R2 ani publicznych endpointów.
4. Strategic Value i rozszerzona analiza AI są docelowo Premium, ale nie są pokazywane, dopóki nie zostaną wdrożone i zwalidowane.
5. Predykcja ML, sygnał Value i opublikowany typ to trzy różne rzeczy (pkt 6).
6. Po wygaśnięciu Premium konto wraca do Free i zachowuje swoje dane (polubienia, ustawienia, historię transakcji).

## 2. Cennik [ZATWIERDZONE]

| Kod produktu | Plan | Cena | Okres | Stripe | CoinGate |
|---|---|---:|---|---|---|
| `premium_7d` | Premium 7 Days | $9.99 | 7 dni | jednorazowo | jednorazowo |
| `premium_monthly` | Premium Monthly | $19.99 | 1 miesiąc | subskrypcja odnawiana | jednorazowo, 1 miesiąc |
| `premium_yearly` | Premium Yearly | $119.99 | 1 rok | subskrypcja odnawiana | jednorazowo, 1 rok |
| `premium_lifetime` | Premium Lifetime | $199.00 | bez daty końca, w okresie funkcjonowania OwlTips | jednorazowo | jednorazowo |

Bez okresów próbnych, rabatów i kodów. Ceny w USD; zmiana tylko za zgodą właściciela.
Kwestie do rozstrzygnięcia przed startem (pkt 8): czy ceny są brutto (VAT konsumencki UE), jak prezentować USD klientom z PL/UE.

## 3. Tabela uprawnień

Legenda: ✅ pełny dostęp · ◐ zakres ograniczony (opis) · — brak · ⏸ moduł niegotowy, niewidoczny dla nikogo poza adminem.

| Obszar | Anonim | Free | Premium | Admin | Uzasadnienie |
|---|---|---|---|---|---|
| Bieżące opublikowane typy (`standard`) | — [REKOMENDACJA: licznik dzisiejszych typów bez treści] | ◐ do 3 dziennie, tylko typy z `access_tier=free` [STAN] | ✅ wszystkie | ✅ + szkice | rdzeń wartości Premium; Free dostaje codziennie realne typy |
| Bieżące typy Value | — | ◐ do 3 dziennie [STAN], **wstrzymane do zatwierdzenia metodologii Value** | ✅ [wstrzymane jw.] | ✅ | Value bez metodologii nie może być sprzedawane (A-09) |
| Analiza przy typie (krótkie uzasadnienie autora) | — | ✅ dla widocznych typów [REKOMENDACJA] | ✅ | ✅ | uzasadnienie jest częścią typu i buduje zaufanie; dziś nie jest zwracane nikomu (A-08) |
| Szczegóły meczu: zawodnicy, turniej, nawierzchnia, termin, wynik | ✅ | ✅ | ✅ | ✅ | dane faktograficzne, niski koszt |
| Kursy | — | ◐ kurs z publikacji typu + najlepszy kurs dla widocznych typów [REKOMENDACJA] | ✅ porównanie wszystkich bukmacherów i ruch kursu | ✅ | pełne porównanie wymaga ciągłego pozyskiwania danych 6 dostawców (koszt) |
| H2H | ◐ bilans spotkań [REKOMENDACJA] | ◐ bilans + ostatnie spotkania [REKOMENDACJA] | ✅ pełne, z nawierzchnią i wynikami setów | ✅ | podstawowe H2H to standard rynkowy; szczegóły to wartość analityczna |
| Form | — | ◐ ostatnie 5 meczów W/L [REKOMENDACJA] | ✅ forma z nawierzchnią, rywalami, czasem na korcie | ✅ | jw. |
| Statistics (serwis, return, statystyki okien czasowych) | — | — [STAN: usuwane z odpowiedzi] | ✅ | ✅ | najdroższe w przygotowaniu i najbardziej analityczne |
| Predykcja modelu (prawdopodobieństwa) | — | — [REKOMENDACJA: tylko dla typów, które widzi] | ✅ dla meczów w ofercie | ✅ | główna własność intelektualna; dziś publiczna (A-01) |
| Dropping Odds | — | ◐ 3 najsilniejsze sygnały [STAN] | ✅ pełna lista | ✅ | sygnał czasowo wrażliwy; Free widzi próbkę |
| Strategic Value | ⏸ | ⏸ | ⏸ → docelowo ✅ po walidacji | ✅ podgląd | pkt 4 |
| Analiza AI | ⏸ | ⏸ | ⏸ → docelowo ✅ po walidacji | ✅ podgląd | pkt 5 |
| Historia rozliczonych typów | ✅ podstawowa [REKOMENDACJA: publiczna dla wiarygodności] | ✅ podstawowa, bez limitu czasu | ✅ + filtry i zestawienia (jeśli wdrożone) | ✅ + audyt | zasada transparentności (pkt 7) |
| Statystyki skuteczności | ✅ podstawowe | ✅ podstawowe | ✅ + przekroje (rynek, typ, tour, nawierzchnia, okresy) | ✅ | jw. |
| Głosowanie kciukiem (w górę / w dół) [ZATWIERDZONE 19.12.2026] | — (ranking publiczny) | ✅ na widocznych typach, do startu meczu | ✅ | ✅ | zastępuje Like/Unlike; ranking głosujących bez progu; Trending i Users choice |
| Konto: profil, ustawienia, plan, transakcje, anulowanie odnowienia | — | ✅ | ✅ | ✅ | pkt 9 briefu |
| Panel administracyjny | — | — | — | ✅ każda operacja autoryzowana i w audycie | |

Kwestia do decyzji [REKOMENDACJA]: typy z `access_tier=premium` po rozliczeniu trafiają do historii widocznej dla wszystkich
(z kursem, wynikiem i rynkiem). Bez tego historia byłaby niepełna, a skuteczność dla Free liczona z wybranej próbki.

## 4. Strategic Value [ZATWIERDZONE: niewidoczne do czasu walidacji]

Stan: istnieje tylko nazwa (`tip_type = strategic_value`) i pozycja „Stats Bets” w nawigacji (do usunięcia, A-07).
Przed udostępnieniem właściciel otrzymuje do akceptacji: metodologię (zmienne, źródła, sposób liczenia, progi),
backtest na archiwum z okresem walidacyjnym poza okresem dopasowania, ocenę stabilności w czasie, przykłady na
rzeczywistych meczach, sposób prezentacji i wpływ na limity/ceny. Do tego czasu: brak pozycji w nawigacji, brak
endpointu dla użytkowników, typów `strategic_value` nie da się opublikować użytkownikom (blokada w API).

## 5. Analiza AI [ZATWIERDZONE: niewidoczna do czasu walidacji]

Zasady, gdy powstanie: generowana wyłącznie z danych w systemie (forma, H2H, nawierzchnia, statystyki, kursy) przekazanych
jawnie w kontekście; każde liczbowe stwierdzenie musi wynikać z tych danych (walidacja po wygenerowaniu: liczby w tekście
porównane z danymi wejściowymi, odrzucenie przy niezgodności); osobno argumenty za i przeciw, ryzyka, niepewność;
oddzielone dane historyczne od przewidywań; stały dopisek, że to nie gwarancja wyniku. Analiza nie zmienia predykcji
ani typu i nie publikuje niczego automatycznie; zapisywana z wersją promptu, modelu i danych wejściowych.
Przed startem: zakres, przykłady na rzeczywistych danych, wyniki walidacji, koszt na mecz i miesięcznie, prezentacja.

## 6. Predykcja, Value, typ [ZATWIERDZONE]

| Pojęcie | Gdzie | Kto tworzy | Niezmienność |
|---|---|---|---|
| Predykcja ML | tabele predykcji v2 (wersja modelu, czas, wersja cech) | pipeline | wersjonowana |
| Value | sygnał liczony z predykcji i kursów kanonicznych (metodologia do ustalenia: źródło kursu referencyjnego, świeżość, próg) | pipeline | wersjonowany |
| Opublikowany typ | `published_tips` | admin ręcznie | niezmienny po publikacji, korekty jako rewizje |

Predykcja nie staje się typem automatycznie; Value nie publikuje typu; AI nie zastępuje modelu ani zatwierdzenia.

## 7. Historia rozliczonych typów [ZATWIERDZONE + REKOMENDACJE]

- Dostępna dla Free i Premium bez limitu czasu [ZATWIERDZONE, rekomendacja właściciela]; dla anonimów [REKOMENDACJA].
- Wszystkie rozliczone i wycofane typy, w tym przegrane; wycofany typ pokazany jako wycofany z powodem (nie znika).
- Każdy wpis: wydarzenie, rynek kanoniczny, selekcja, linia, kurs z publikacji, bukmacher/źródło kursu, czas publikacji,
  analiza, autor, numer wersji (z listą korekt), wynik końcowy. Wymaga uzupełnienia schematu (A-05).
- Statusy wyniku [REKOMENDACJA mapowania]: `won`, `lost`, `void` z powodem: `retirement` (krecz), `cancelled` (odwołany),
  `walkover`, `other`; `unresolved` nie jest pokazywany jako wynik, tylko jako „oczekuje na rozliczenie”.
- Rozliczenie na kursie i parametrach zamrożonych w publikacji; korekta rozliczenia = nowa rewizja widoczna w historii.

Statystyki skuteczności [REKOMENDACJA metodologii, do zatwierdzenia przed publikacją liczb]:
- liczba typów: opublikowane, rozliczone, oczekujące, wycofane;
- trafność = wygrane / (wygrane + przegrane); zwroty pokazane osobno, nie wliczane ani nie ukrywane;
- zysk przy stałej stawce 1 jednostki na kursie z publikacji: wygrana = kurs − 1, przegrana = −1, zwrot = 0;
  yield/ROI = zysk / liczba typów wygranych+przegranych (stawki zwróconych nie liczą się do obrotu);
- przedziały: 7 dni, 30 dni, od początku, zakres własny; zawsze z liczbą typów w próbce;
- typy wycofane przed meczem nie wchodzą do skuteczności, ale są widoczne na liście.

## 8. Kwestie wymagające decyzji właściciela

| # | Decyzja | Rekomendacja |
|---|---|---|
| D-1 | Zakres Free z tabeli w pkt 3 (H2H, Form, kursy, analiza przy typie, predykcja przy widocznych typach) | przyjąć jak w tabeli |
| D-2 | Historia i statystyki dla anonimów | tak (wiarygodność, marketing) |
| D-3 | Typy Premium w historii po rozliczeniu widoczne dla wszystkich | tak (kompletność) |
| D-4 | Metodologia skuteczności i yield (pkt 7) | przyjąć |
| D-5 | Łączenie zakupów (np. 7 dni kupione w trakcie miesiąca) | okres jednorazowy dokleja się po końcu obecnego; subskrypcja liczy się wg własnego okresu |
| D-6 | Zwrot pełny / częściowy / chargeback | pełny: dostęp odebrany natychmiast; częściowy: dostęp zostaje; chargeback: dostęp zawieszony do wyjaśnienia |
| D-7 | Nieudane odnowienie | dostęp do końca opłaconego okresu, potem Free (bez okresu łaski) |
| D-8 | Ceny brutto/netto i VAT konsumencki UE, prezentacja USD | do ustalenia z księgową przed startem |
| D-9 | Zgoda na natychmiastowe dostarczenie treści cyfrowych (prawo odstąpienia 14 dni) | checkbox w checkoucie, treść do akceptacji prawnika |
