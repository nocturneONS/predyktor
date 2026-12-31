-- Cofa 20261231_portugal_books.sql. Najpierw wdrożyć User API bez „pt” w COUNTRY_BOOKS.
DELETE FROM public.bookmakers WHERE country = 'pt' AND provider IN ('betano_de','betclic');
UPDATE public.bookmakers SET active = false WHERE country = 'pt';
