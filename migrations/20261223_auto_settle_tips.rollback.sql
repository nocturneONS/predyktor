-- Wyłącza automat; dotychczasowe rozliczenia zostają (historia jest nieusuwalna).
DROP TRIGGER IF EXISTS tennis_events_auto_settle_tips ON public.tennis_events;
DROP FUNCTION IF EXISTS app_private.auto_settle_on_result();
DROP FUNCTION IF EXISTS app_private.auto_settle_event_tips(uuid);
DROP FUNCTION IF EXISTS app_private.tip_outcome(text,text,numeric,jsonb,text,text);
DROP FUNCTION IF EXISTS app_private.tip_name_overlap(text,text);
