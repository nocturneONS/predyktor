-- Usuwa schemat billing TYLKO wtedy, gdy nie ma w nim zamówień. Księgi z zamówieniami ten plik nie skasuje.
BEGIN;
DO $$ BEGIN
  IF to_regclass('billing.orders') IS NOT NULL AND EXISTS (SELECT 1 FROM billing.orders) THEN
    RAISE EXCEPTION 'billing.orders is not empty: export the ledger first';
  END IF;
END $$;
DROP SCHEMA IF EXISTS billing CASCADE;
DROP ROLE IF EXISTS predyktor_billing_monitor;
DROP ROLE IF EXISTS predyktor_billing_settler;
COMMIT;
