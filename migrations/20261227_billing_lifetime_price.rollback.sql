BEGIN;
UPDATE billing.plans SET price_cents = 25000 WHERE code = 'lifetime';
COMMIT;
