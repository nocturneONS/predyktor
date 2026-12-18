# Zużycie GitHub Actions — pomiar 11–18.12.2026 (Etap 11)

Cel z planu: < 1500 min/mies. łącznie dla obu repozytoriów po przejściu na prywatne repo w styczniu (limit GitHub Free: 2000 min/mies. dla prywatnych repo).

Metoda: wszystkie uruchomienia z API (`actions/runs`, dzień po dniu), czas = `updated_at − run_started_at` zaokrąglony w górę do minuty, pominięte `skipped`. Workflowy mają po jednym zadaniu (sprawdzone na próbkach), więc to dobre przybliżenie minut rozliczanych. Repozytoria są dziś publiczne — te minuty nie są jeszcze liczone do limitu.

## Ostatnie 8 dni

| Repo | Uruchomienia | Minuty | z tego PR/push | z tego harmonogram/ręczne |
|---|---|---|---|---|
| predyktor | 2651 | ok. 3340 | ok. 2980 | 359 |
| predyktor-www | 603 | ok. 610 | ok. 520 | 87 (build GitHub Pages) |

Ponad 85% minut to testy uruchamiane przez pull requesty i pushe — w tym okresie powstało kilkaset PR, często z 6–8 osobnymi workflowami testów na każdy.

## Po konsolidacji (#286/#287, www #156; od 18.12 16:00)

| Repo | Minuty CI na PR (średnio) | Uwagi |
|---|---|---|
| predyktor | ok. 2 | Workers CI 1 min + testy Pythona 1 min; walidacja ML 2–3 min tylko przy zmianach ML |
| predyktor-www | ok. 1 | jeden workflow `frontend-checks.yml` |

## Prognoza na styczeń (repo prywatne)

| Pozycja | Min/mies. |
|---|---|
| Pipeline produkcyjny (ok. 3 przebiegi/dzień × 3 min) | 250–300 |
| Monitoring ML (raz dziennie) | ok. 75 |
| Retencja Neon (raz dziennie) | ok. 30 |
| Wdrożenia ręczne (Workery, strona) | ok. 50 |
| Build GitHub Pages | 0 (do wyłączenia przy przejściu na prywatne repo) |
| **Stałe razem** | **ok. 400–450** |
| CI dla PR przy 100 PR/mies. | ok. 200–300 |
| **Razem** | **ok. 650–750** |

Wniosek: przy normalnym tempie zmian cel < 1500 min/mies. jest osiągalny z zapasem. Ryzyko: tempo z 11–17.12 (ok. 300 PR tygodniowo, często od automatycznych agentów) dałoby ok. 2500 min/mies. nawet po konsolidacji. Przed styczniem: ograniczyć liczbę równoległych PR od agentów albo grupować zmiany w mniej PR.

## Do powtórzenia

Co tydzień do końca stycznia; po przejściu na prywatne repo porównać z rozliczeniem w Settings → Billing (rzeczywiste minuty).
