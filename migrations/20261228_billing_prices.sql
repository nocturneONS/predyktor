-- Cennik (właściciel, 28.12.2026, 17:11): 19 $, 99 $, 199 $. Zamówień jeszcze nie było.
UPDATE billing.plans SET price_cents = CASE code WHEN 'month' THEN 1900 WHEN 'year' THEN 9900 WHEN 'lifetime' THEN 19900 END WHERE code IN ('month', 'year', 'lifetime');
