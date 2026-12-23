# Archiwum NHL

Tu trafiają pliki do treningu modelu NHL: wyniki, statystyki i kursy z zakończonych sezonów.

- Najwygodniej: CSV, jeden plik na sezon, na przykład `2025-26.csv`. Inne formaty i podział też są w porządku, dopasuję wczytywanie.
- Potrzebne minimum: data, gospodarz, gość, gole obu drużyn oraz informacja, czy mecz skończył się w regulaminowym czasie, po dogrywce czy po karnych.
- Bardzo przydatne: kursy (zwycięzca, handicap, suma goli, najlepiej otwarcia i zamknięcia), strzały, bramkarz wyjściowy, gry w przewadze.
- Limit GitHuba: 100 MB na plik. Repozytorium jest teraz publiczne.

## Źródła danych o meczach (`mecze/`)

- Mecze i bramkarze: MoneyPuck.com, za zgodą.
- Kursy 2025/26 i 2026/27: minmaxxxer (Hugging Face), licencja CC BY 4.0.
- Zwycięzcy 2013–2025: jonathanncoletti (Kaggle), CC0.
