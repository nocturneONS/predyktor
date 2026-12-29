-- Supabase (predyktor-auth): użytkownik usuwa własne konto logowania.
-- Wywołuje User API przez /rest/v1/rpc/delete_own_account z tokenem użytkownika — po wyczyszczeniu danych w Neon.
-- Bez klucza service_role w Workerze: funkcja usuwa wyłącznie konto z bieżącego tokenu (auth.uid()).
CREATE OR REPLACE FUNCTION public.delete_own_account()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v uuid := auth.uid();
BEGIN
  IF v IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  DELETE FROM auth.users WHERE id = v;
END $function$;
REVOKE ALL ON FUNCTION public.delete_own_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO authenticated;
