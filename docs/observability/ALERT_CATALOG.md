# Katalog alertów PREDYKTOR (Etap 12)

Odbiorca: punkt kontaktowy `PREDYKTOR — e-mail właściciela` (twszolek01@gmail.com, członek organizacji Grafana), ustawiony bezpośrednio w regułach (`notification_settings`). Test wysyłki: 18.12.2026, 15:50 (reguła testowa, usunięta). Stany: OK / WARNING / CRITICAL; brak danych = UNKNOWN i nigdy nie oznacza OK.

| Alert | Warunek | Próg | Severity | Czas utrzymania | Komponent | Wpływ | Diagnoza |
|---|---|---|---|---|---|---|---|
| Kursy: brak udanego batcha od ponad 5 h | `time() - max(max_over_time(predyktor_job_last_success_timestamp_seconds{operation="odds_batch"}[12h]))` | > 18 000 s (batche co 4 h) | critical | 10 min; brak danych → alarm | odds-orchestrator | nieaktualne kursy i Dropping Odds | instancje Workflow `predyktor-odds-batch` w Cloudflare, logi orchestratora (`odds_provider_batch_completed`, `telemetry_export_failed`) |
| Kursy: bukmacher z nieudanym przebiegiem | `min by (provider)(last_over_time(predyktor_provider_run_success[5h])) < 1` | < 1 | warning | od razu; brak danych → OK (obsługuje alert wyżej) | Workery ingestion | snapshot nie jest nadpisywany danymi z niepełnego cyklu | Workflow `predyktor-odds-<provider>`, logi Workera ingestion |
| Dostępność: test syntetyczny nie przechodzi | `sum by (job, instance)(increase(probe_all_success_sum[15m])) / sum by (job, instance)(increase(probe_all_success_count[15m]))` | < 0,5 | critical | 10 min; brak danych → alarm | Synthetic Monitoring: `owltips-strona` (https://owltips.app/), `user-api` (/history/stats), `supabase-auth` (/auth/v1/health z publicznym kluczem `apikey`); co 5 min, 2 lokalizacje | strona, API lub logowanie niedostępne dla użytkowników | wynik testu w Testing & synthetics → Synthetics; status Cloudflare Pages/Workers i Supabase |

Do dodania po kolejnych etapach: pipeline produkcyjny (brak udanego przebiegu > 14 h), aktualność danych dashboardu, błędy weryfikacji tokenów w user-api, Neon, płatności.
