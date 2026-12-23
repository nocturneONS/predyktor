# Model piłkarski v1 (23.12.2026)

Samodzielne prognozy 1X2, powyżej/poniżej 2,5 gola i BTTS dla 12 lig. Kursy nie są cechą modelu; służą do oceny i sygnałów po prognozie.

- Cechy: siła ataku i obrony z goli, strzałów i strzałów celnych (aktualizacja po każdym meczu), forma strzelecka z 5 i 15 meczów, dni odpoczynku, miesiąc.
- Wybór wariantu (`cv`, sezony 2021/22–2024/25): 1X2 `logit_form`, O/U i BTTS `blend_form`.
- Odłożony egzamin (`exam`, mecze od 01.07.2025): `exam_v1.json`. Ten okres jest zużyty — wersja 2 wymaga nowych meczów jako egzaminu.
- 23.12.2026, poprawka: średnia ligi zmieniała się w trakcie dnia meczowego (mecz widział wyniki innych spotkań z tego samego dnia). Egzamin przeliczono raz po poprawce, bez zmiany ustawień: zwycięzca bez zmian (51,1%), O/U 56,6% → 56,5%, BTTS 56,1% → 56,0%.
- Odrzucone po testach: H2H (bez poprawy), seria meczów bez remisu (nie zwiększa szansy remisu), odsetek remisów z poprzedniego sezonu (korelacja 0,15; bez poprawy ponad siłę drużyn).

    python -m football.test_leakage
    python -m football.model cv

## Prognozy

    python -m football.predict mecze.json prognozy.json
    python -m football.test_predict

- Remis nigdy nie jest typem ani sygnałem. Model liczy jego szansę tylko po to, żeby nie zawyżać szans drużyn.
- Sygnały po prognozie: rynek daje stronie co najmniej 10 pp więcej niż model; kurs na powyżej/poniżej 2,5 spadł o co najmniej 4% od pierwszego odczytu.
- Nazwy drużyn: `names.py`. Brak pewnego dopasowania, wyniki ligi starsze niż 28 dni lub za mało meczów = brak prognozy z podanym powodem.

## Bieżące wyniki

`results.py` działa dwa razy na dobę w głównym pipeline (zadanie `football-results`) i dopisuje wczorajsze mecze do tabeli `football_results`. Wymaga sekretu `API_SPORTS_KEY`. Plan Free nie daje bieżącego sezonu wstecz (tylko wczoraj–jutro), więc luki uzupełnia się plikami CSV.

Status: kursy Superbetu zbiera wspólna partia (`architecture-v2`, `workers/superbet/football.ts`), co 2 godziny razem z tenisem. Prognozy ruszą po uzupełnieniu wyników od 31.10.2026.
