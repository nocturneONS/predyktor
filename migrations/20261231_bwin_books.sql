-- 31.12.2026, 16:37 (właściciel): bwin na stronie w Niemczech, Hiszpanii i Portugalii (kursy z bwin.de). Po 20261231_bwin.sql; pozostałe wiersze bez zmian.
INSERT INTO public.bookmakers (provider, country, name, active) VALUES
  ('bwin_de', 'de', 'bwin', true), ('bwin_de', 'es', 'bwin', true), ('bwin_de', 'pt', 'bwin', true)
ON CONFLICT (provider, country) DO UPDATE SET active = true;
