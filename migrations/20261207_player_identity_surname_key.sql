-- Canonical surname-key extraction shared by admin identity review queries.
-- Supports both "Surname F. Given" and "Given Surname" bookmaker formats.
CREATE OR REPLACE FUNCTION public.tennis_player_surname_key(input_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  WITH tokens AS (
    SELECT token, position, length(token) AS token_length
    FROM regexp_split_to_table(regexp_replace(lower(coalesce(input_name,'')), '[^a-z0-9]+', ' ', 'g'), '[[:space:]]+') WITH ORDINALITY AS parts(token,position)
    WHERE token ~ '[a-z]'
  ), stats AS (
    SELECT
      (array_agg(token ORDER BY position) FILTER (WHERE position=1 AND token_length>=3))[1] AS first_full,
      min(position) FILTER (WHERE position=1 AND token_length>=3) AS first_full_position,
      min(position) FILTER (WHERE token_length=1) AS first_initial_position,
      max(position) FILTER (WHERE token_length>=3) AS last_full_position,
      (array_agg(token ORDER BY position DESC) FILTER (WHERE token_length>=3))[1] AS last_full
    FROM tokens
  )
  SELECT CASE
    WHEN first_initial_position > first_full_position
     AND first_initial_position < last_full_position
    THEN first_full
    ELSE last_full
  END
  FROM stats
$$;

GRANT EXECUTE ON FUNCTION public.tennis_player_surname_key(text) TO predyktor_user_api;
