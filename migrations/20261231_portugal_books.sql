-- 31.12.2026, 12:59 (właściciel): Portugalia na stronie. Betano (kursy z Niemiec), Betclic (kursy z Polski), Placard i Solverde. Polskie, niemieckie i hiszpańskie wiersze bez zmian.
UPDATE public.bookmakers SET active = true WHERE (provider, country) IN (('placard_pt','pt'), ('solverde_pt','pt'));
INSERT INTO public.bookmakers (provider, country, name, active) VALUES
  ('betano_de', 'pt', 'Betano', true), ('betclic', 'pt', 'Betclic', true)
ON CONFLICT (provider, country) DO UPDATE SET active = true;
