-- 26.12.2026, 10:35: nowe ceny (decyzja właściciela): miesiąc 20 $ (promocja na start, potem 25 $), rok 100 $, dożywotni 250 $.
-- Zamówienia złożone wcześniej zachowują swoją kwotę. Te same ceny pokazuje PLANS w src/platform-v3.js (predyktor-www).
-- Koniec promocji to osobna zmiana: price_cents = 2500 dla 'month'.
BEGIN;
UPDATE billing.plans SET price_cents = CASE code WHEN 'month' THEN 2000 WHEN 'year' THEN 10000 WHEN 'lifetime' THEN 25000 END;
COMMIT;
