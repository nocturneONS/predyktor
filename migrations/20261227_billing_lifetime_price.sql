-- 27.12.2026, 10:32: plan dożywotni 200 $ zamiast 250 $ (decyzja właściciela). Na stronie 250 $ jest przekreślone (PLANS w src/platform-v3.js, predyktor-www).
-- Zamówienia złożone wcześniej zachowują swoją kwotę. Koniec promocji to osobna zmiana: price_cents = 25000 dla 'lifetime'.
BEGIN;
UPDATE billing.plans SET price_cents = 20000 WHERE code = 'lifetime';
COMMIT;
