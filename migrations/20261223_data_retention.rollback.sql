-- Wyłącza przenoszenie. Usuniętych wierszy nie przywraca: ich źródłem są pliki w R2 (archive/unused-markets, archive/football-odds-history).
DROP FUNCTION IF EXISTS app_private.retention_prune_logs();
DROP FUNCTION IF EXISTS app_private.retention_prune(text, date, bigint, bigint);
DROP FUNCTION IF EXISTS app_private.retention_rows(text, date);
DROP FUNCTION IF EXISTS app_private.retention_days(text, int);
DROP FUNCTION IF EXISTS app_private.is_used_tennis_market(text, text);
DROP TABLE IF EXISTS app_private.retention_log;
