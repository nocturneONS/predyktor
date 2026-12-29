BEGIN;
UPDATE billing.plans SET price_cents = CASE code WHEN 'month' THEN 1999 WHEN 'year' THEN 11999 WHEN 'lifetime' THEN 19900 END;
COMMIT;
