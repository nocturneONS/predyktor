# Zeus — zasady generowania typów

## Kwalifikacja meczu

- Strategia korzysta z zapisanej predykcji modelu i prawdopodobieństw rynku z chwili utworzenia predykcji.
- Uwzględnia wyłącznie VALUE: faworyt modelu i faworyt rynku muszą być różnymi zawodnikami.
- Bezwzględna różnica prawdopodobieństwa modelu i rynku musi wynosić co najmniej 5 punktów procentowych.
- Domyślny typ zwycięzcy wskazuje faworyta rynku.

## Pierwsze odświeżenie kursów

- Kurs otwarcia pozostaje niezmienny w `tennis_event_odds_history`.
- Dla każdego wyniku rynku zwycięzcy zapisywany jest osobny pierwszy snapshot po odświeżeniu źródła.
- Zeus czeka, aż pierwszy snapshot będzie dostępny dla obu stron u każdego bukmachera z kompletnym rynkiem zwycięzcy.
- Underdogiem jest zawodnik przeciwny do faworyta rynku.
- Jeśli kurs underdoga spadnie o co najmniej 5% względem kursu otwarcia u minimum trzech różnych bukmacherów, Zeus zmienia typ na underdoga WIN.
- W pozostałych przypadkach wybiera faworyta rynku WIN.
- Jeden bukmacher jest liczony tylko raz, nawet jeśli dostarcza więcej niż jeden rynek zwycięzcy.

## Publikowane selekcje

- Zawsze publikowany jest typ zwycięzcy z najlepszym aktualnym, otwartym kursem po zakończeniu pierwszej rundy odświeżeń.
- Dodatkowo publikowany jest dokładny wynik 2:0, jeżeli istnieje zatwierdzony i otwarty rynek dokładnego wyniku.
- Jeżeli rynek zawiera wyniki best-of-five (np. 3:0, 3:1 lub 3:2), dokładny wynik nie jest publikowany.
- Kurs dla każdej selekcji i bukmacher, który go wystawił, są zapisywane w historii.

## Historia i rozliczanie

- `zeus_strategy_decisions` przechowuje stan oczekiwania i decyzję strategii.
- `zeus_strategy_picks` przechowuje każdą opublikowaną selekcję osobno wraz z kursem i bukmacherem.
- Panel administratora pokazuje pełną historię opublikowanych typów.
- Skuteczność, trafienia i rozliczanie typów pozostają niepodłączone do czasu wdrożenia osobnego systemu settlement strategii.
