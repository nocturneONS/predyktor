# Dropping Odds — pierwszy backtest (Etap 5, 18.12.2026)

Wstępny wynik na danych od 06.12.2026. Tylko odczyt z Neon (te same dane, które od 18.12 trafiają do archiwum R2 `archive/odds-history/`). Nic w produkcie nie zostało zmienione.

## Metoda

- Rynek: zwycięzca meczu (`TENNIS_MATCH_WINNER`, selekcje `PARTICIPANT_A` / `PARTICIPANT_B`).
- Mecze: zakończone, wynik regularny z `winner_side` (412 meczów z wynikiem; 381 z kursami u co najmniej 3 bukmacherów).
- Dla każdego bukmachera i selekcji: kurs otwarcia = pierwsza obserwacja, kurs zamknięcia = ostatnia obserwacja przed `scheduled_at`.
- Spadek = (otwarcie − zamknięcie) / otwarcie. Obecna reguła produktu: spadek ≥ 5% u ≥ 3 bukmacherów (`workers/shared/dropping-odds.ts`).
- Trafienie: selekcja wygrała mecz. ROI: stawka 1 na selekcję po najlepszym kursie zamknięcia spośród bukmacherów.
- „Implied”: średnia z 1/kurs zamknięcia (z marżą bukmachera).

## Wyniki

| Reguła | Sygnały | Trafienia | Implied (z marżą) | Śr. najlepszy kurs | ROI |
|---|---|---|---|---|---|
| Wszystkie selekcje (baza, ≥ 3 bukm.) | 755 | 50,2% | 54,4% | 2,74 | −9,1% |
| Spadek ≥ 5% u ≥ 2 bukm. | 91 | 45,1% | 54,1% | 2,58 | −24,6% |
| **Spadek ≥ 5% u ≥ 3 bukm. (obecna reguła)** | **67** | **47,8%** | **54,9%** | **2,44** | **−21,0%** |
| Spadek ≥ 5% u ≥ 4 bukm. | 50 | 44,0% | 52,6% | 2,60 | −24,2% |
| Spadek ≥ 10% u ≥ 3 bukm. | 31 | 45,2% | 53,3% | 2,62 | −23,0% |

## Wnioski

1. **Na tej próbie sygnał nie daje przewagi.** Selekcje z obecnej reguły wygrywały w 47,8% przypadków, a rynek po spadku wyceniał je średnio na ok. 50% (54,9% z marżą ok. 9%). ROI po najlepszym kursie zamknięcia: −21%, gorzej niż obstawianie wszystkich selekcji (−9%, czyli sama marża).
2. **Próba jest za mała na rozstrzygnięcie.** 67 sygnałów z 12 dni: przedział ufności 95% dla trafień to ok. ±12 pkt proc. Wynik nie dowodzi, że sygnał szkodzi — tylko że nie ma dowodu, że pomaga.
3. **Konsekwencja produktowa:** Dropping Odds należy przedstawiać jako informację o ruchu rynku, bez sugerowania skuteczności lub zysku (zgodne z zasadą „bez fikcyjnych funkcji” i z oceną prawną z Etapu 9). Żadnych liczb skuteczności Dropping Odds w marketingu, dopóki backtest na większej próbie ich nie potwierdzi.
4. **Progi:** zaostrzanie reguły (≥ 4 bukm., ≥ 10%) nie poprawia wyniku na tej próbie; obecny próg zostaje bez zmian do kolejnego pomiaru.

## Dalsze kroki (Etap 5)

- Powtarzać backtest co miesiąc na rosnącym archiwum R2 (cel: ≥ 300 sygnałów przed jakąkolwiek decyzją o progach).
- Miara bez marży: zmiana prawdopodobieństwa po normalizacji proporcjonalnej obu stron (1/kurs podzielone przez sumę 1/kurs) zamiast surowego procentu spadku — do porównania w kolejnym backteście.
- Niezależność źródeł: zmierzyć, jak często spadki u różnych bukmacherów następują w tej samej godzinie (kopiowanie kursów), zanim „3 bukmacherów” będzie traktowane jako 3 niezależne potwierdzenia.
- Rozszerzyć backtest na sumy gemów i setów po ustaleniu rozliczeń linii.
