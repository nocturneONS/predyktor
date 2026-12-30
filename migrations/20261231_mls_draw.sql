-- MLS: remis bywa typem (właściciel, 30.12.2026, 12:34), więc musi się sam rozliczyć. Reszta funkcji bez zmian.
DO $do$
DECLARE d text := pg_get_functiondef('app_private.sport_tip_outcome(text,text,numeric,jsonb)'::regprocedure);
  a constant text := E'  IF v_kind = \'winner\' AND p_selection IN (\'home\',\'away\') THEN\n';
  b constant text := E'  IF p_market = \'FOOTBALL_1X2\' AND p_selection = \'draw\' THEN\n    RETURN QUERY SELECT CASE WHEN h = a THEN \'won\' ELSE \'lost\' END, NULL::text; RETURN;\n  END IF;\n';
BEGIN
  IF position(b in d) > 0 THEN RETURN; END IF;
  IF length(d) - length(replace(d, a, '')) <> length(a) THEN RAISE EXCEPTION 'sport_tip_outcome: nie znaleziono miejsca na remis'; END IF;
  EXECUTE replace(d, a, b || a);
END $do$;
