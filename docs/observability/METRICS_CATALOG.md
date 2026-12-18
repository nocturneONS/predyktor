# Katalog metryk PREDYKTOR (Etap 12)

Eksport: OTLP/HTTP JSON do Grafana Cloud (`https://otlp-gateway-prod-eu-west-4.grafana.net/otlp`), kod w `workers/shared/telemetry.ts`. Token w sekrecie Workera `GRAFANA_OTLP_AUTHORIZATION`. Eksport po zakończeniu zadania, w osobnym kroku Workflow bez ponowień, timeout 3 s; błąd eksportu tylko w logach (`telemetry_export_failed`), nigdy nie zmienia wyniku zadania.

**Etykiety (biała lista):** `project`, `environment`, `service`, `operation`, `provider`, `dataset`, `status`. Grafana dodaje `job`, `service_name`, `service_namespace`, `deployment_environment` z atrybutów zasobu. Bez identyfikatorów użytkowników, meczów i transakcji.

**Typ:** wszystkie metryki to gauge (Workery są bezstanowe, więc liczniki skumulowane nie mają sensu). Próbka pojawia się tylko po wykonaniu zadania, dlatego zapytania używają `max_over_time`/`last_over_time` z oknem dłuższym niż odstęp między zadaniami.

| Metryka | Jednostka | Etykiety | Źródło | Znaczenie |
|---|---|---|---|---|
| `predyktor_job_last_run_timestamp_seconds` | s (Unix) | operation | odds-orchestrator (`odds_batch`) | koniec ostatniego przebiegu, sukces lub błąd |
| `predyktor_job_last_success_timestamp_seconds` | s (Unix) | operation | jw. | koniec ostatniego udanego przebiegu (emitowana tylko przy sukcesie) |
| `predyktor_job_duration_seconds` | s | operation | jw. | czas od startu Workflow do końca |
| `predyktor_job_success` | 0/1 | operation | jw. | wynik ostatniego przebiegu |
| `predyktor_job_records_processed` | liczba | operation | jw. | liczba wydarzeń w opublikowanym katalogu kursów |
| `predyktor_provider_run_success` | 0/1 | operation, provider | jw. | wynik przebiegu każdego bukmachera (sts, efortuna, lvbet, superbet, betfan, betclic) |
| `predyktor_dataset_last_update_timestamp_seconds` | s (Unix) | dataset | jw. (`odds_snapshot`) | czas publikacji snapshotu kursów w R2 |
| `predyktor_neon_probe_success` | 0/1 | operation=`odds_batch_probe` | odds-orchestrator, krok `observability-probes` po udanym batchu | zapytanie kontrolne do Neon (tylko odczyt, login publishera) |
| `predyktor_neon_probe_duration_seconds` | s | operation | jw. | czas zapytania kontrolnego |
| `predyktor_dataset_last_update_timestamp_seconds` | s (Unix) | dataset=`odds_history` | jw. | ostatnia obserwacja kursu w `tennis_event_odds_history` (ostatni wiersz po kluczu głównym) |
| `predyktor_dataset_last_update_timestamp_seconds` | s (Unix) | dataset=`dashboard_predictions`, `dashboard_settled`, `dashboard_strategies` | jw. (R2 `head`) | czas wgrania plików pipeline'u produkcyjnego do prywatnego R2 — aktualność pipeline'u |

Sondy działają tylko po batchu kursów (co 4 h), kiedy Neon i tak jest wybudzony — na planie Free nie dokładają czasu compute. Weryfikacja 18.12.2026, 16:50: Neon 311 ms, 18 punktów, HTTP 200.

Testy syntetyczne (Grafana Synthetic Monitoring, folder PREDYKTOR, co 5 min z 2 lokalizacji): `owltips-strona`, `user-api`, `supabase-auth`; metryki `probe_all_success_sum/count`, `probe_all_duration_seconds` itd.

Pierwsza weryfikacja 18.12.2026, 15:47: ręczny batch wysłał 12 punktów (HTTP 200), wszystkie widoczne w `grafanacloud-prom`; czas batcha 193 s, 52 wydarzenia.

Planowane (kolejne fazy): pipeline produkcyjny i rankingi (GitHub Actions), user-api (żądania, błędy, weryfikacja tokenów Supabase), dostawcy (429/5xx/timeouty), Supabase Auth (testy syntetyczne), Neon (sondy SQL), płatności po Etapie 10.
