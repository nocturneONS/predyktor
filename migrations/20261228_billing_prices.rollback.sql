UPDATE billing.plans SET price_cents = CASE code WHEN 'month' THEN 2000 WHEN 'year' THEN 10000 WHEN 'lifetime' THEN 20000 END WHERE code IN ('month', 'year', 'lifetime');
