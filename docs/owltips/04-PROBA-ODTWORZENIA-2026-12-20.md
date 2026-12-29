# Próba odtworzenia danych i skan sekretów — 20.12.2026

## 1. Odtworzenie bazy Neon z punktu w czasie (PITR)
- Gałąź `restore-drill-20261220` utworzona z produkcji na chwilę 2026-12-20 05:00 UTC; gotowa w kilka sekund, bez zmiany planu Neon (Free).
- Porównanie z produkcją (te same zapytania na obu gałęziach):

| Dane | Kopia z 05:00 UTC | Produkcja |
|---|---|---|
| mecze (`tennis_events`) | 448 | 448 |
| zawodnicy (`tennis_players`) | 3 271 | 3 271 |
| historia kursów (`tennis_event_odds_history`) | 117 557, ostatni wpis 04:26:35 UTC | 117 557, ostatni wpis 04:26:35 UTC |
| konta (`user_profiles`) | 3 | 3 |
| opublikowane typy | 0 | 0 |
| trigger głosowania i funkcja rankingu (migracja 19.12) | są | są |

Wynik: kopia zgodna co do wiersza. Okno odtwarzania na planie Free jest krótkie (godziny), dlatego trwała kopia historii kursów to archiwum w R2 (pkt 2).

## 2. Odczyt archiwum historii kursów z R2
- Plik `archive/odds-history/2026/2026-12-18.jsonl.gz` (191 kB gzip) pobrany i rozpakowany: 7 649 wierszy JSONL, 0 błędnych, zakres 00:07:48–20:54:06 UTC.
- Ta sama doba w Neon: 7 649 wierszy, identyczny zakres czasu. Wynik: archiwum kompletne i czytelne.
- Kopia katalogów: `predyktor-snapshots-backup` (104 obiekty, 17.12).

## 3. Zdarzenie wykryte przy próbie
- Partie kursów 20.12 o 00:07 i 04:23 UTC zakończone błędem `provider_batch_partial_failure: efortuna`: eFortuna zwraca 404 „Structure with id ufo:sprt:0x not found” dla `timeFilter=tomorrow` (brak tenisa w ofercie na jutro). Skutek: brak publikacji katalogu od 19.12 20:53 UTC i brak pliku archiwum za 19.12. Danych nie utracono (surowe zmiany zostają w Neon 30 dni; czyszczenie rusza tylko po świeżym zapisie archiwum).
- Poprawka: PR #322 — pusty katalog eFortuna traktowany jako brak turniejów. Po wdrożeniu: uzupełnić archiwum za 19.12 ręcznym uruchomieniem z `archiveDays: ["2026-12-19"]`.

## 4. Skan sekretów w historii git
- Przeszukane: cała historia (`git log --all -p`) obu repozytoriów, wzorce: adresy Postgres z hasłem, hasła Neon (`npg_`), tokeny Telegram, Cloudflare, GitHub, Grafana, klucze Supabase (`service_role`, `sb_secret_`), JWT, klucze prywatne, przypisania `password/secret/token`.
- `predyktor`: brak sekretów (znalezione: hasło lokalnej bazy testowej w CI `postgres@localhost`, nazwy zmiennych `TOKEN_*` w skrypcie testowym).
- `predyktor-www`: hasło do dawnej bramki panelu w `config.js` (commit 23428b3 z 27.11, usunięte 5.12 w c282078) — nadal w historii publicznego repozytorium. Do decyzji właściciela: zmienić to hasło wszędzie, gdzie mogło być użyte; repozytorium staje się prywatne w styczniu.
- GitHub secret scanning: włączone w `predyktor-www`, wyłączone w `predyktor` (do włączenia przez właściciela: Settings → Advanced Security).
