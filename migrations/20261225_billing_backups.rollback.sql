-- Usuwa tylko dziennik kopii i funkcje; pliki w R2 zostają.
BEGIN;
DROP FUNCTION IF EXISTS billing.export_ledger(), billing.record_backup(text, text, int);
DROP TABLE IF EXISTS billing.backups;
COMMIT;
