-- 31.12.2026, 16:58 (właściciel): Włochy na stronie. bet365, Winamax i bwin (kursy z Niemiec), William Hill (kursy z Hiszpanii). Po 20261231_bwin.sql; pozostałe wiersze bez zmian.
INSERT INTO public.bookmakers (provider, country, name, active) VALUES
  ('bet365_de', 'it', 'bet365', true), ('winamax_de', 'it', 'Winamax', true), ('williamhill_es', 'it', 'William Hill', true), ('bwin_de', 'it', 'bwin', true)
ON CONFLICT (provider, country) DO UPDATE SET active = true;
