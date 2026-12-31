DELETE FROM public.bookmakers WHERE country = 'es' AND provider <> 'williamhill_es';
UPDATE public.bookmakers SET active = false WHERE country IN ('de', 'es');
ALTER TABLE public.bookmakers DROP CONSTRAINT IF EXISTS bookmakers_pkey;
ALTER TABLE public.bookmakers ADD CONSTRAINT bookmakers_pkey PRIMARY KEY (provider);
