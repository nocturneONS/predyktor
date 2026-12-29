-- Stage 2: retirement handling checked per provider (2026-12-18).
-- All six providers void a match-winner bet when a player retires (refund /
-- odds 1.00), and settle only selections already decided at the moment of
-- retirement (e.g. an Over line already passed). That is one settlement rule for
-- the four canonical markets, so the single profile stays; its description and
-- evidence are updated from "not yet verified" to the checked rule.
--
-- Evidence level: Betfan and LV BET from their published terms; STS, Fortuna,
-- Betclic and Superbet from 2026 secondary summaries of their terms (official
-- text to be re-checked when terms change). Promotions (e.g. Superbet
-- "Super Przewaga") are not part of the market contract.

BEGIN;

UPDATE public.canonical_settlement_profiles
   SET description = 'Rozliczenie na wyniku całego meczu. Krecz, wycofanie lub dyskwalifikacja w trakcie meczu: zakład unieważniony (zwrot, kurs 1,00), chyba że wynik zakładu był już rozstrzygnięty w chwili przerwania (np. przekroczona linia Powyżej). Sprawdzone dla STS, eFortuna, Betclic, Superbet, LV BET i Betfan 18.12.2026.',
       settlement_rules = '{"period":"full_match","retirement":"void_unless_already_decided","walkover_before_start":"void"}'::jsonb,
       source_evidence = jsonb_build_object(
         'review', 'stage2-2026-12-18',
         'providers', jsonb_build_object(
           'betfan', 'Regulamin internetowych zakładów wzajemnych BETFAN (zatw. 28.10.2024), § 3.8.10 i § 3.8.19: przerwany mecz tenisa - zakłady unieważnione poza już rozstrzygniętymi',
           'lvbet', 'Regulamin LV BET (zatw. 13.05.2022), § 15 ust. 1 lit. a: zwrot przy przedwczesnym zakończeniu spotkania (np. krecz w tenisie)',
           'sts', 'bet.org.pl (akt. 02.12.2026) i meczyki.pl (akt. 22.07.2026): zwycięzca meczu anulowany (SOLO zwrot, AKO kurs 1,00); rozstrzygnięte zdarzenia rozliczane',
           'efortuna', 'jw.: zwycięzca meczu anulowany; rozstrzygnięte zakłady ważne; nazwa rynku "krecz=zwrot"',
           'betclic', 'jw.: zwycięzca meczu anulowany; suma gemów i liczba setów anulowane, chyba że warunek już spełniony',
           'superbet', 'meczyki.pl (akt. 22.07.2026): zwrot dla zdarzeń nierozstrzygniętych; promocja Super Przewaga nie jest częścią rynku'),
         'to_recheck', 'STS, eFortuna, Betclic, Superbet: potwierdzić w oficjalnym tekście regulaminu przy jego zmianie'),
       updated_at = now()
 WHERE settlement_profile_id = 'TENNIS_FULL_MATCH_PROVIDER_RULES';

COMMIT;
