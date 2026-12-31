-- 31.12.2026, 10:47 i 10:56 (właściciel): kursy marki pobieramy raz i pokazujemy w każdym kraju, w którym ma licencję. Firma może więc mieć kilka krajów.
-- Niemcy: Winamax, Betano, Betway, Sportingbet, bet365. Hiszpania: William Hill, bet365, Betway, Winamax. Polskie wiersze bez zmian.
ALTER TABLE public.bookmakers DROP CONSTRAINT IF EXISTS bookmakers_pkey;
ALTER TABLE public.bookmakers ADD CONSTRAINT bookmakers_pkey PRIMARY KEY (provider, country);
UPDATE public.bookmakers SET active = true WHERE (provider, country) IN (('winamax_de','de'), ('betano_de','de'), ('betway_de','de'), ('sportingbet_de','de'), ('bet365_de','de'), ('williamhill_es','es'));
INSERT INTO public.bookmakers (provider, country, name, active) VALUES
  ('bet365_de', 'es', 'bet365', true), ('betway_de', 'es', 'Betway', true), ('winamax_de', 'es', 'Winamax', true)
ON CONFLICT (provider, country) DO UPDATE SET active = true;
