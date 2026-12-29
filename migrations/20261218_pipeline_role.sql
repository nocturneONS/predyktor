-- Etap 1: dedykowana rola dla pipeline'ów GitHub Actions (predykcje, rozliczenia, rankingi,
-- monitoring ML) zamiast właściciela bazy (neondb_owner).
-- Zakres: tylko DML na tabelach public (bez DDL, bez zarządzania rolami), z wyłączeniem
-- opublikowanych typów i słownika kanonicznego, które pipeline tylko czyta; w app_private
-- wyłącznie kupony użytkowników (rozliczane przez pipeline). Brak dostępu do profili,
-- uprawnień Premium, grantów i audytu.
-- Logowanie: rolę z hasłem (predyktor_pipeline_login_prod) zakłada właściciel w konsoli Neon,
-- żeby hasło nie trafiło do transkryptu ani repozytorium; potem:
--   GRANT predyktor_pipeline TO predyktor_pipeline_login_prod;
-- Rollback: przełączyć sekret NEON_DATABASE_URL z powrotem na właściciela, następnie
--   DROP POLICY ... (lista poniżej); REVOKE ALL ...; DROP ROLE predyktor_pipeline;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_pipeline') THEN
    CREATE ROLE predyktor_pipeline NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO predyktor_pipeline;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO predyktor_pipeline;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO predyktor_pipeline;

-- Tylko odczyt: opublikowane typy (niezmienne, zarządzane przez API admina) i słownik kanoniczny.
REVOKE INSERT, UPDATE, DELETE ON public.published_tips, public.published_tip_revisions,
  public.published_tip_settlements, public.published_tip_audit,
  public.canonical_markets, public.canonical_selections, public.canonical_settlement_profiles,
  public.market_kind_reclassification_audit
  FROM predyktor_pipeline;

GRANT USAGE ON SCHEMA app_private TO predyktor_pipeline;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_private.user_coupons, app_private.user_coupon_legs TO predyktor_pipeline;

-- Polityki RLS dla tabel z włączonym RLS (pipeline zapisuje tożsamości zawodników i wydarzeń).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'admin_event_match_review_history', 'admin_event_match_reviews',
    'tennis_event_markets', 'tennis_event_odds_first_update', 'tennis_event_odds_history',
    'tennis_event_outcomes', 'tennis_event_provider_ids', 'tennis_player_aliases',
    'tennis_player_identity_review', 'tennis_player_provider_ids'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'pipeline_all') THEN
      EXECUTE format('CREATE POLICY pipeline_all ON public.%I FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true)', t);
    END IF;
  END LOOP;
END $$;
