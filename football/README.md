# Model piłkarski v1 (23.12.2026)

Samodzielne prognozy 1X2, powyżej/poniżej 2,5 gola i BTTS dla 12 lig. Kursy nie są cechą modelu; służą do oceny i sygnałów po prognozie.

- Cechy: siła ataku i obrony z goli, strzałów i strzałów celnych (aktualizacja po każdym meczu), forma strzelecka z 5 i 15 meczów, dni odpoczynku, miesiąc.
- Wybór wariantu (`cv`, sezony 2021/22–2024/25): 1X2 `logit_form`, O/U i BTTS `blend_form`.
- Odłożony egzamin (`exam`, mecze od 01.07.2025): `exam_v1.json`. Ten okres jest zużyty — wersja 2 wymaga nowych meczów jako egzaminu.
- Odrzucone po testach: H2H (bez poprawy), seria meczów bez remisu (nie zwiększa szansy remisu), odsetek remisów z poprzedniego sezonu (korelacja 0,15; bez poprawy ponad siłę drużyn).

    python -m football.test_leakage
    python -m football.model cv

Status: niewdrożony. Brakuje kalendarza i kursów piłkarskich od bukmacherów, bieżących wyników i słownika nazw drużyn.
