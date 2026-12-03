# Hades / Zeus / Hera — trwały ledger

## Zasady bankrolla i stawek

- Hades, Zeus i Hera mają **oddzielne bankrolli początkowe po 1 000 J**.
- Bankroll każdej strategii jest raportowany osobno jako 1 000 J + skumulowany wynik rozliczonych zakładów tej strategii.
- Bankroll nie jest limitem stawki ani aktywnej ekspozycji. Zakłady mogą przekraczać aktualny bankroll.
- Hades i Hera mają niezależne ścieżki progresji ×2 po każdej porażce; wygrana zamyka daną ścieżkę. Ścieżki nie wpływają na siebie.
- Zeus pozostaje flat stake 50 J i nie prowadzi progresji.
- Stawki bazowe Hadesa i Hery wynoszą 100 J.

## Restart 1 grudnia 2026

Początek nowego okresu jest zapisany jako `2026-11-30T23:00:00Z`, czyli 1 grudnia 2026, 00:00 w strefie Europe/Warsaw.

`strategy_accounts.effective_from` jest trwałym cutoffem. Backfill, synchronizacja settlementu, aktywne ścieżki i nowe alokacje są ograniczone do tego momentu lub później. Starsze predykcje i mecze nie zostaną ponownie użyte do odtwarzania historii strategii.

Reset produkcyjny jest osobną, destrukcyjną operacją i **nie jest wykonywany przez pipeline**. Skrypt `scripts/reset_strategy_ledger.py` domyślnie działa w trybie dry-run. Wykonanie wymaga obu argumentów:

```bash
python scripts/reset_strategy_ledger.py --apply --confirm-reset STRATEGY-LEDGER-2026-12-01
```

Skrypt usuwa wyłącznie rekordy `strategy_bets` i `strategy_paths` sprzed cutoffu, a następnie ustawia trzy konta na 1 000 J z datą 1 grudnia. Jeśli po cutoffie istnieją już zakłady lub ścieżki, reset odmawia działania, żeby nie skasować nowego okresu. Nie usuwa tabeli `predictions`, wyników meczów, archiwów CSV ani danych treningowych ML.

## Trwałość danych

`strategy_bets` jest źródłem prawdy o zakładach i ich wynikach. Nie ma klucza obcego do `predictions`, ponieważ operacyjne rekordy meczów mogą być usuwane przez retencję. Migawka zakładu zawiera dane potrzebne do odtworzenia historii: fixture ID, nazwiska, tour, kickoff, strony faworytów, prawdopodobieństwa, kurs BETFAN, źródło i czas migawki kursu, rynek, wybór, stawkę, ścieżkę progresji, wynik i profit delta.

`strategy_paths` przechowuje aktywne i zamknięte progresje. `strategy_accounts` przechowuje niezależny bankroll początkowy i cutoff dla każdej strategii.

Nie należy dodawać retencji ani kaskadowego usuwania do tych tabel. Usunięcie rekordu z `predictions` nie może usuwać zakładu ani statystyk.

## Przepływ

1. Settlement MoviOdds aktualizuje rekordy meczów.
2. `run_strategy_cycle` rozlicza wcześniej zapisane zakłady idempotentnie.
3. Brakujące historyczne zakłady są uzupełniane wyłącznie od cutoffu.
4. Nowe zakłady są przydzielane do oczekujących predykcji od cutoffu według dotychczasowych progów, kursów i sortowania.
5. Każda alokacja jest zapisywana tylko raz dzięki unikalności `provider + provider_match_id + strategy`.
6. Eksport `strategies.json` zawiera statystyki, osobny bankroll każdej strategii, historię i aktywne alokacje.
7. Publiczny dashboard wyłącznie renderuje ten eksport; nie wylicza stawek ani bankrolla.

## Tabele

- `strategy_accounts`: oddzielne bankrolli początkowe i cutoff Hadesa, Zeusa i Hery.
- `strategy_paths`: stan progresji Hadesa i Hery.
- `strategy_bets`: trwały ledger zakładów, bez FK do `predictions`; stawka i profit delta używają nieograniczonego typu `NUMERIC`, bez limitu precyzji kolumny.
- `strategy_config`: stara tabela wspólnego limitu pozostawiona dla kompatybilności; nie jest używana przez nowy silnik.

## Operacje

Schemat jest tworzony przez `ensure_schema()` z `db/schema.sql`. Każdy cykl blokuje rekordy kont strategii `FOR UPDATE`, aby workflowy nie wykonywały równoległych alokacji na tych samych kontach. Ponowne uruchomienie nie zmienia zapisanych stawek i nie rozlicza zakładu drugi raz.

Dashboard pobiera `strategies.json` przy starcie, ręcznym odświeżeniu i automatycznie co pięć minut.
