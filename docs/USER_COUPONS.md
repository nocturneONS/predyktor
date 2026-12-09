# Kupony użytkowników PREDYKTOR

## Zasady produktu

- Kupon wymaga zalogowanego, aktywnego konta.
- Kupon SINGLE zawiera dokładnie jeden typ; AKO zawiera od 2 do 12 typów.
- Dozwolone stawki: 0,5 J, 1 J, 2 J, 3 J i 5 J.
- W wersji pierwszej rozliczany jest rynek zwycięzcy meczu (A/B), wybierany z dostępnych kursów w katalogu.
- Kurs, bukmacher, zawodnicy, turniej, termin i wskazanie są kopiowane do niezmiennego zapisu w momencie zatwierdzenia.
- Po zatwierdzeniu kuponu nie można go edytować ani usunąć. Wyczyścić można wyłącznie roboczy kupon przed zatwierdzeniem.
- Klucz idempotencji chroni przed podwójnym złożeniem kuponu po ponowieniu żądania.
- Backend akceptuje tylko kanoniczne wydarzenie z bazy, którego status to scheduled i termin jeszcze nie nastąpił. Kurs, bukmacher i wskazany zawodnik muszą odpowiadać aktualnemu, zatwierdzonemu outcome w NeonDB; wartości przesłane z przeglądarki nie są zaufane, a nieaktualny kurs jest odrzucany.
- W jednym kuponie można dodać najwyżej jeden typ na mecz. Maksymalnie 12 nóg; kurs łączny nie może przekraczać 1 000 000 000.

## Rozliczenie

src/user_coupons.py korzysta z tych samych oficjalnych źródeł ATP/Challenger i WTA co system rozliczania predykcji. Typ rozlicza się dopiero po uzyskaniu jednoznacznego, oficjalnego wyniku dla dokładnej pary zawodników i daty (z dotychczasową tolerancją granicy doby). Wynik niejednoznaczny lub niedostępny pozostawia typ otwarty do ponowienia.

- Zwycięzca wskazany przez użytkownika: won.
- Inny oficjalny zwycięzca: lost.
- Walkower lub krecz: void (kurs nogi 1, zwrot stawki tej nogi).
- Brak/niejednoznaczność wyniku: typ pozostaje pending.

Kupon AKO przegrywa, gdy co najmniej jedna noga jest przegrana. Wygrywa, gdy wszystkie nogi są rozliczone jako won lub void i co najmniej jedna jest won. Jeśli wszystkie nogi są void, kupon ma status void i zwraca stawkę.

ROI = suma zysku netto rozliczonych kuponów / suma stawek rozliczonych kuponów won/lost × 100%. W pełni voidowane kupony są wyłączone z obrotu i ROI. Trafione typy to nogi won; do mianownika skuteczności wliczane są nogi won i lost, a void są wyłączone.

## API

- POST /coupons — nieodwracalne zatwierdzenie kuponu.
- GET /coupons — historia własnych kuponów.
- GET /stats — własne ROI, bilans i trafione typy.
- GET /leaderboard — publiczny ranking użytkowników.

Wszystkie endpointy poza publicznym rankingiem wymagają tokenu Supabase. Tabele znajdują się w app_private; snapshot kuponu jest chroniony triggerami przed edycją/usunięciem. API ma wyłącznie uprawnienia do odczytu i wstawiania kuponów. Pipeline rozliczający korzysta z roli bazodanowej backendu.

## Zakres MVP

W tej wersji frontend udostępnia wybór kursu zwycięzcy meczu z katalogu. Rynki typu suma gemów/setów i dokładny wynik nie są jeszcze oferowane do gry, ponieważ obecny oficjalny importer wyników nie gwarantuje dla nich kompletnego, wiarygodnego rozliczenia. Nie wolno ich dodawać, dopóki nie powstanie osobna, testowana logika rozliczania.
