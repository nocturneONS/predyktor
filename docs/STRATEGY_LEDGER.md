# Hades / Zeus / Hera — trwały ledger

## Zasady kapitału

- Wspólny limit aktywnej ekspozycji dla trzech strategii wynosi zawsze **1 000 J**.
- Suma stawek zakładów ze statusem \`pending\` nie może przekroczyć 1 000 J.
- Rozliczenie lub void zwalnia zarezerwowaną stawkę.
- Zysk i strata zmieniają wyłącznie statystyki historyczne. Nie zmieniają limitu ekspozycji ani stawek bazowych.
- Hades i Hera mają niezależne ścieżki progresji ×2 po porażce; Zeus pozostaje flat stake.

## Trwałość danych

\`strategy_bets\` jest źródłem prawdy o zakładach i ich wynikach. Nie ma klucza obcego do \`predictions\`, ponieważ operacyjne rekordy meczów mogą być usuwane przez retencję. Migawka zakładu zawiera dane potrzebne do odtworzenia historii: fixture ID, nazwiska, tour, kickoff, strony faworytów, prawdopodobieństwa, kurs, stawkę, ścieżkę progresji, wynik i profit delta.

\`strategy_paths\` przechowuje aktywne i zamknięte progresje. \`strategy_config\` utrwala wspólny limit 1 000 J.

Nie należy dodawać retencji ani kaskadowego usuwania do tych tabel. Usunięcie rekordu z \`predictions\` nie może usuwać zakładu ani statystyk.

## Przepływ

1. Settlement MoviOdds aktualizuje rekordy meczów.
2. \`run_strategy_cycle\` rozlicza wcześniej zarezerwowane zakłady idempotentnie.
3. Brakujące historyczne zakłady są uzupełniane z rozliczonych predykcji.
4. Nowe zakłady są przydzielane do oczekujących predykcji według dotychczasowych progów, kursów i sortowania.
5. Każda alokacja jest zapisywana tylko raz dzięki unikalności \`provider + provider_match_id + strategy\`.
6. Eksport \`strategies.json\` zawiera statystyki, historię, aktywne alokacje, zarezerwowaną ekspozycję i wolny limit.
7. Publiczny dashboard wyłącznie renderuje ten eksport; nie wylicza stawek ani bankrolla.

## Tabele

- \`strategy_config\`: pojedynczy limit 1 000 J.
- \`strategy_paths\`: stan progresji Hadesa i Hery.
- \`strategy_bets\`: trwały ledger zakładów, bez FK do \`predictions\`.

## Operacje

Schemat jest tworzony przez \`ensure_schema()\` z \`db/schema.sql\`. Każdy cykl strategii blokuje wiersz konfiguracji \`FOR UPDATE\`, aby równoległe workflowy nie mogły przydzielić ponad limit. Ponowne uruchomienie nie zmienia zapisanych stawek i nie rozlicza zakładu drugi raz.

Dashboard pobiera \`strategies.json\` przy starcie, ręcznym odświeżeniu i automatycznie co pięć minut.
