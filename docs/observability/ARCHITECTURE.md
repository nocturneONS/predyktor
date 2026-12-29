# PREDYKTOR / OwlTips — architektura i stan monitoringu (Etap 12, Faza A)

Stan na 18.12.2026, ok. 15:30 (Europe/Warsaw). Audyt tylko do odczytu: GitHub (`nocturneONS/predyktor`, `nocturneONS/predyktor-www`), Cloudflare (API konta), Neon, Supabase, Grafana Cloud. Bez zmian produkcyjnych.

## 1. Komponenty i role

| Warstwa | Komponent (rzeczywista nazwa) | Rola |
|---|---|---|
| Frontend | Cloudflare Pages `owltips` (owltips.app, www.owltips.app) | strona i platforma OwlTips (`/platforma`); wdrożenie ręcznym workflowem `deploy-owltips-site.yml` |
| Frontend (do stycznia) | GitHub Pages `nocturneons.github.io/predyktor-www` | stara lokalizacja strony; wyłączenie w styczniu 2027 (Etap 11) |
| Frontend (staging/podgląd) | Pages `predyktor-admin-staging`, `predyktor-dashboard-preview` | staging panelu admina, podgląd |
| API użytkownika | Worker `predyktor-user-api` (+ `-staging`) | typy, historia, Dropping Odds wg planu, `/strategy-picks`, trasy admina; każde zapytanie z tokenem sprawdza sesję w Supabase (`/auth/v1/user`) |
| API publiczne | Worker `predyktor-public-api` | manifest snapshotu, Dropping Odds w zakresie Free; katalog kursów 410 |
| Kursy | Worker `predyktor-odds-orchestrator` (cron `7,12,23,34,41,52 * * * *`) + Workflows `predyktor-odds-{sts,efortuna,lvbet,betfan,betclic,superbet}`, `predyktor-odds-batch`, `predyktor-odds-aggregation` | synchronizacja kursów 6 bukmacherów, publikacja snapshotu do R2 |
| Ingestion | Workery `predyktor-{sts,efortuna,lvbet,betfan,betclic,superbet}-ingest(-prod)` (+ staging) | pobieranie ofert od bukmacherów, zapis do Neon na dedykowanych loginach |
| Wyzwalacz pipeline'u | Worker `predyktor-pipeline-trigger` (cron `0 0,12 * * *`, `0 18,19 * * 1`) | `workflow_dispatch` workflowu `predyktor-pipeline.yml` na `main` |
| Pipeline (GitHub Actions) | `PREDYKTOR production pipeline` | predykcje, rozliczenia z archiwum CSV, eksport danych dashboardu do prywatnego R2; w poniedziałek o 20:00 PL rankingi ATP/WTA |
| Monitoring ML (GitHub Actions) | `PREDYKTOR ML v1 vs v2 prospective monitoring` (cron `45 2 * * *`) | porównanie modeli, zapis do Neon |
| Retencja (GitHub Actions) | `Neon event retention` (av2: cron `17 3 * * *`; main: ręcznie) | czyszczenie zdarzeń |
| Magazyn | R2 `predyktor-public-snapshots` (prywatny), `predyktor-snapshots-backup` | snapshoty kursów i dane dashboardu (`dashboard/latest/`), kopia |
| Baza | Neon `billowing-breeze-37306871`, gałąź produkcyjna `br-broad-poetry-bht3ehzc`, staging `br-green-river-bhcbm40k`; plan Free | dane biznesowe: mecze, rynki, kursy, typy, historia, uprawnienia (`app_private.user_entitlements`) |
| Tożsamość | Supabase prod `aruivojpzsotaenoppti`, staging `ywuhdfisrrhpepxweggt` | tylko logowanie: e-mail + hasło (`signUp`, `signInWithPassword`, `resetPasswordForEmail`), sesja z `autoRefreshToken`; brak OAuth; Supabase nie jest bazą biznesową |
| CI/CD | GitHub Actions (oba repo) | testy, wdrożenia przez `workflow_dispatch` z potwierdzeniem |
| Nieużywane / do porządków | `predyktor-comeon-ingest-prod`, `predyktor-comeon-ws-probe`, `predyktor-sts-probe` | stare Workery (Etap 8); `referral-exchange-api-test` należy do innego projektu |

## 2. Diagram

```mermaid
flowchart LR
  U[Użytkownik] --> P[Cloudflare Pages owltips.app]
  P -->|logowanie, sesja| SB[(Supabase Auth)]
  P -->|Bearer JWT| UA[Worker user-api]
  P --> PA[Worker public-api]
  UA -->|/auth/v1/user| SB
  UA --> NEON[(Neon PostgreSQL)]
  UA --> R2[(R2 predyktor-public-snapshots)]
  PA --> R2
  CRON1((cron 6x/h)) --> OR[odds-orchestrator + Workflows]
  OR --> ING[6 Workerów ingestion]
  ING -->|HTTP| BK[Bukmacherzy: STS, eFortuna, LVBet, Betfan, Betclic, Superbet]
  ING --> NEON
  OR --> NEON
  OR --> R2
  CRON2((cron 00/12 UTC, pn)) --> PT[pipeline-trigger]
  PT -->|workflow_dispatch| GH[GitHub Actions: production pipeline]
  GH -->|wyniki, rankingi| EXT[tennisdata, ATP, WTA, inne]
  GH --> NEON
  GH --> R2
  subgraph Dev[Ścieżka wdrożeń]
    DEV[Repozytoria GitHub] --> CI[CI i workflow_dispatch] -->|wrangler deploy| CF[Cloudflare Workers/Pages]
  end
```

## 3. Procesy cykliczne (katalog)

| Proces | Harmonogram | Gdzie | Oczekiwany rezultat | Sygnał „działa” |
|---|---|---|---|---|
| Synchronizacja kursów | co 2 h (min. 23, nieparzyste godziny czasu warszawskiego) | odds-orchestrator + Workflows | nowe kursy w Neon, snapshot w R2 | znacznik czasu snapshotu w R2 i ostatnie `tennis_event_odds_history` |
| Pipeline produkcyjny | 00:00 i 12:00 UTC | pipeline-trigger → GitHub Actions | predykcje, rozliczenia, dane dashboardu w R2 `dashboard/latest/` | `generated_at` w plikach dashboardu |
| Rankingi ATP/WTA | pn 18:00/19:00 UTC (wykonanie o 20:00 PL) | ten sam workflow | snapshot rankingów | data rankingu |
| Monitoring ML | 02:45 UTC | GitHub Actions | migawka porównania modeli w Neon | ostatni wpis migawki |
| Retencja zdarzeń | 03:17 UTC (av2) | GitHub Actions | usunięte stare zdarzenia | wynik uruchomienia |

## 4. Krytyczne operacje

Logowanie i odświeżanie sesji (Supabase), weryfikacja tokenu w user-api, odczyt typów i historii, publikacja typu przez admina, synchronizacja kursów, publikacja snapshotu, pipeline predykcji i rozliczeń, wdrożenia Workerów.

## 5. Zewnętrzni dostawcy danych

| Dostawca | Host | Dane | Kto pobiera |
|---|---|---|---|
| STS, eFortuna, LVBet, Betfan, Betclic (begmedia), Superbet | sts.pl, api.efortuna.pl, offer.lvbet.pl, betfan.pl, offering.begmedia.com, production-superbet-offer-pl.freetls.fastly.net | oferty i kursy | Workery ingestion |
| Wyniki | results.tennisdata.com, gettennisscore.com, protennislive.com | wyniki meczów | pipeline (Python) |
| ATP / WTA | atptour.com, api.wtatennis.com, wtafiles.wtatennis.com | rankingi | pipeline (Python) |

Limity zapytań i autoryzacja dostawców — do uzupełnienia w Fazie B (w kodzie brak jawnych limitów).

## 6. Obecny poziom monitorowania

- Grafana Cloud (stack `vibrantcow2449`, region EU): 13 źródeł danych (Prometheus, Loki, Tempo, Graphite, Infinity, Pyroscope, k6, usage i inne), 0 reguł alertów, 0 Contact Points, brak dashboardów PREDYKTORA (tylko domyślne w folderze GrafanaCloud). Synthetic Monitoring włączony (API eu-west-2), lista sprawdzeń niedostępna przez obecny dostęp. Stan zgodny z briefem.
- Cloudflare: Workers Observability (logi) włączone na user-api, public-api, odds-orchestrator, pipeline-trigger, betfan-ingest. Brak eksportu do Grafany.
- Neon: plan Free; brak eksportu metryk. Supabase: brak Log Drains (do sprawdzenia planu).
- GitHub Actions: status tylko w GitHub. Brak heartbeatów procesów.

## 7. Braki (katalog)

1. Brak heartbeatów i „ostatniego sukcesu” dla synchronizacji kursów, pipeline'u, rankingów i monitoringu ML.
2. Brak sprawdzania aktualności danych (wiek snapshotu w R2, `generated_at` plików dashboardu).
3. Brak testów dostępności strony, user-api, public-api i Supabase Auth.
4. Brak telemetrii błędów dostawców (429, 5xx, timeouty) poza logami Workerów.
5. Brak metryk Neon (połączenia, błędy) i sond SQL.
6. Brak alertów i odbiorców (Contact Points — do uzgodnienia z właścicielem).
7. Brak widoku wdrożeń (GitHub) w Grafanie.

## 8. Plan MVP (Faza C) — propozycja

1. Synthetic Monitoring (bez zmian w kodzie): HTTP dla owltips.app, `user-api /history/stats`, `public-api` manifest, `aruivojpzsotaenoppti.supabase.co/auth/v1/health`.
2. Aktualność danych bez zmian w produkcji: sprawdzenie Synthetic Monitoring (lub źródło Infinity) wieku snapshotu przez publiczny manifest public-api.
3. Jeden Worker z telemetrią: odds-orchestrator wysyła po batchu metryki `predyktor_job_*` przez OTLP HTTP w `ctx.waitUntil` (błąd eksportu tylko logowany).
4. Neon: lekka sonda SQL (tylko odczyt, osobny login) uruchamiana z Synthetic Monitoring/Workera — `select now() - max(...)` dla kluczowych tabel.
5. GitHub: ostatnie uruchomienie pipeline'u produkcyjnego przez źródło Infinity (GitHub REST API, token tylko do odczytu).
6. Dashboard `00 — SYSTEM OVERVIEW` w folderze `PREDYKTOR` ze stanami OK/WARNING/CRITICAL/UNKNOWN; brak danych = UNKNOWN.

Wymaga decyzji lub sekretów właściciela: token Grafana Cloud z prawem zapisu metryk (OTLP) jako sekret Workera; token GitHub tylko do odczytu dla Infinity; konto testowe do syntetycznego logowania (preferowany staging Supabase); odbiorcy alertów.
