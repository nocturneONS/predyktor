# Retencja danych — pomiar i propozycja (Etap 7, 18.12.2026)

Uzupełnia `ML_V2_ONLY_AND_RETENTION_DECISION.md` (15.12) i `RETENTION_DEPENDENCY_AUDIT.md`. Nic nie zostało usunięte; usuwanie wymaga osobnej zgody właściciela.

## Pomiar produkcji (Neon, gałąź produkcyjna, 18.12.2026 ok. 19:20)

| Pozycja | Wartość |
|---|---|
| Rozmiar bazy | 108 MB (limit planu Free: 0,5 GB na projekt) |
| `tennis_event_outcomes` | 32 MB, ok. 53,6 tys. wierszy |
| `tennis_event_odds_history` | 20 MB, ok. 103 tys. wierszy (od 06.12.2026) |
| `tennis_event_markets` | 16 MB, ok. 21,9 tys. wierszy |
| `tennis_event_odds_first_update` | 4,9 MB, ok. 49 tys. wierszy |
| Przyrost historii kursów | ok. 9,1 tys. wierszy/24 h, ok. 86 tys./7 dni (ok. 17 MB/tydz. z indeksami) |
| Powtórzenia w historii | 36 na 86 tys. — tabela przechowuje już tylko zmiany kursu |
| Wiersze historii dla meczów zakończonych (> 2 dni) | 85,9 tys. z 112 tys. (77%) |
| Archiwum wyników w Git (`archiwum/`) | 15 MB; paczka repozytorium 9 MB |

Prognoza bez retencji: przy obecnym tempie (ok. 20 MB/tydz. łącznie z rynkami i selekcjami) limit 0,5 GB zostanie osiągnięty w ciągu ok. 20 tygodni, czyli w maju 2027.

## Archiwum przed retencją (wdrożone 18.12, #297)

Etap 5 potrzebuje danych historycznych do backtestu Dropping Odds, a decyzja z 15.12 przewiduje 72 h retencji surowych zmian kursu. Dlatego najpierw powstało archiwum:

- po pierwszym batchu kursów z crona każdego dnia orchestrator zapisuje historię kursów z poprzedniego dnia UTC do prywatnego R2: `archive/odds-history/YYYY/YYYY-MM-DD.jsonl.gz`,
- każdy wiersz zawiera zmianę kursu z kontekstem: bukmacher, wydarzenie, rynek (w tym kanoniczny), linia, selekcja,
- uzupełnienie wstecz od 06.12.2026 wykonane ręczną instancją Workflow (`archiveDays`) 18.12 ok. 19:40: 12 plików (06–17.12), razem 105 450 wierszy — dokładnie tyle, ile w Neon przed 18.12 00:00 UTC; łącznie ok. 2,7 MB po kompresji (sprawdzony też dzień 14.12: 22 662 = 22 662).

## Propozycja reguł (do zatwierdzenia)

1. **Historia zmian kursu (`tennis_event_odds_history`)**: w Neon trzymać 30 dni dla meczów zakończonych (zamiast 72 h — mniejsze ryzyko, nadal daleko od limitu); starsze wiersze usuwać tylko wtedy, gdy plik dnia w R2 istnieje i liczba wierszy w metadanych pliku zgadza się z bazą. Nigdy nie usuwać kursów otwarcia (`tennis_event_odds_first_update`), kursów z publikacji typów, predykcji ani rozliczeń.
2. **Rynki i selekcje (`tennis_event_markets`, `tennis_event_outcomes`)**: nie usuwać, dopóki odwołują się do nich predykcje, typy lub rozliczenia; po 90 dniach od meczu można usunąć `raw_payload` (największa część rozmiaru) zostawiając pola kanoniczne — wymaga osobnego pomiaru i próby na gałęzi Neon.
3. **Kryterium wieku**: data meczu (`tennis_events.scheduled_at`) i status, nie `created_at`.
4. **Procedura**: raport wpływu → próba na gałęzi Neon z kontrolą FK → snapshot → wykonanie małymi partiami → kontrola liczby wierszy → alert w Grafanie przy rozbieżności.
5. **Archiwa wyników w Git (`archiwum/`, 15 MB)**: bez pilnej potrzeby przenoszenia; ocenić po przejściu repozytoriów na prywatne (styczeń), ponieważ pipeline czyta je bezpośrednio z repozytorium.

Wymaga decyzji właściciela: okres 30 dni (albo 72 h z decyzji z 15.12) i zgoda na włączenie usuwania po zweryfikowaniu archiwum.
