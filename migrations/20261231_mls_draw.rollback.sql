DO $do$
DECLARE d text := pg_get_functiondef('app_private.sport_tip_outcome(text,text,numeric,jsonb)'::regprocedure);
BEGIN
  EXECUTE replace(d, E'  IF p_market = \'FOOTBALL_1X2\' AND p_selection = \'draw\' THEN\n    RETURN QUERY SELECT CASE WHEN h = a THEN \'won\' ELSE \'lost\' END, NULL::text; RETURN;\n  END IF;\n', '');
END $do$;
