-- Cofa 20261231_bwin_books.sql. Najpierw wdrożyć User API i orkiestrator bez „bwin_de” w COUNTRY_BOOKS. Kursy zostają.
DELETE FROM public.bookmakers WHERE provider = 'bwin_de' AND country IN ('es','pt');
UPDATE public.bookmakers SET active = false WHERE provider = 'bwin_de';
