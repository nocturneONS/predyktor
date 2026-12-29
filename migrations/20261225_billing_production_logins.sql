-- Loginy Workerów płatności na produkcji. Bez haseł: ustawia je właściciel w panelu Neon, a adres połączenia wpisuje w Cloudflare.
-- Każdy login ma tylko swoją rolę: monitor zapisuje wpłaty, settler nadaje Premium. Najpierw wgraj 20261225_billing_core.sql.
BEGIN;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['monitor', 'settler'] LOOP
    IF to_regrole('predyktor_billing_' || r || '_login_prod') IS NULL THEN EXECUTE format('CREATE ROLE %I LOGIN INHERIT CONNECTION LIMIT 20', 'predyktor_billing_' || r || '_login_prod'); END IF;
    EXECUTE format('GRANT %I TO %I', 'predyktor_billing_' || r, 'predyktor_billing_' || r || '_login_prod');
  END LOOP;
END $$;
COMMIT;
