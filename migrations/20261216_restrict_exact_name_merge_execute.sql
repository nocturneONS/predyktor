-- Restrict the automatic exact-name duplicate merge to the current
-- trusted database owner connection. Provider role separation must replace
-- this broad owner-only execution with a dedicated guarded function.
REVOKE EXECUTE ON FUNCTION public.merge_exact_name_player_duplicates(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.merge_exact_name_player_duplicates(uuid[]) TO neondb_owner;
