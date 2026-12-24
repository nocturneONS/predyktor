-- 25.12.2026: bukmacherzy według krajów (prośba właściciela, 00:31). Ta sama marka w innym kraju to osobny dostawca (betclic i betclic_fr),
-- bo ma inne kursy. Porównania, spadki, Value Bets, Market Edge i typy łączą kursy tylko w obrębie jednego kraju.
CREATE TABLE IF NOT EXISTS public.bookmakers (
  provider text PRIMARY KEY CHECK (provider ~ '^[a-z0-9_]{2,40}$'),
  country text NOT NULL CHECK (country ~ '^[a-z]{2}$'),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.bookmakers (provider, country, name, active) VALUES
  ('sts', 'pl', 'STS', true), ('efortuna', 'pl', 'Fortuna', true), ('lvbet', 'pl', 'LV BET', true),
  ('superbet', 'pl', 'Superbet', true), ('betfan', 'pl', 'Betfan', true), ('betclic', 'pl', 'Betclic', true),
  ('winamax_fr', 'fr', 'Winamax', false), ('betclic_fr', 'fr', 'Betclic', false), ('unibet_fr', 'fr', 'Unibet', false), ('bet365_fr', 'fr', 'bet365', false)
ON CONFLICT (provider) DO NOTHING;
REVOKE ALL ON public.bookmakers FROM PUBLIC;
GRANT SELECT ON public.bookmakers TO predyktor_admin_api, predyktor_user_api, predyktor_pipeline;
