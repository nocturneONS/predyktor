#!/usr/bin/env python3
"""Fresh-install and legacy-upgrade tests for the canonical market dictionary migrations.

This test DROPS/recreates only known fixture tables in an isolated CI database.
Never point TEST_DATABASE_URL at a shared, staging, or production database.
"""
from __future__ import annotations

import os
import unittest
from pathlib import Path
from urllib.parse import urlparse

import psycopg
from psycopg import errors


ROOT = Path(__file__).resolve().parents[1]
INITIAL = ROOT / "migrations" / "20261216_canonical_market_dictionary.sql"
RECONCILE = ROOT / "migrations" / "20261217_canonical_market_dictionary_reconcile.sql"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "")


def require_isolated_test_database() -> None:
    database = urlparse(DATABASE_URL).path.rsplit("/", 1)[-1]
    if not DATABASE_URL or "migration_test" not in database:
        raise RuntimeError(
            "Refusing to run destructive migration fixtures: TEST_DATABASE_URL "
            "must point to a dedicated database whose name contains 'migration_test'."
        )


def reset_fixture(conn: psycopg.Connection) -> None:
    conn.execute("""
        DROP TABLE IF EXISTS
          public.tennis_event_outcomes,
          public.tennis_event_markets,
          public.betfan_catalog_outcomes,
          public.betfan_catalog_markets,
          public.provider_selection_aliases,
          public.provider_market_aliases,
          public.canonical_selections,
          public.canonical_markets,
          public.canonical_settlement_profiles,
          public.tennis_players
        CASCADE
    """)


def create_source_tables(conn: psycopg.Connection) -> None:
    conn.execute("""
        CREATE TABLE public.tennis_players (id uuid PRIMARY KEY);

        CREATE TABLE public.tennis_event_markets (
          id bigserial PRIMARY KEY,
          event_provider_id bigint NOT NULL,
          provider_market_id text NOT NULL,
          market_type_id text,
          market_name text,
          market_type_name text,
          market_kind text,
          specifiers jsonb NOT NULL DEFAULT '{}'::jsonb,
          raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.tennis_event_outcomes (
          id bigserial PRIMARY KEY,
          market_id bigint NOT NULL,
          provider_outcome_id text NOT NULL,
          outcome_name text NOT NULL,
          odds numeric,
          previous_odds numeric,
          display_status text,
          raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
          updated_at timestamptz NOT NULL DEFAULT now(),
          approved_selection boolean NOT NULL DEFAULT false
        );

        CREATE TABLE public.betfan_catalog_markets (
          game_id bigint NOT NULL,
          event_id bigint NOT NULL,
          game_name text,
          game_type text,
          argument text,
          market_status text,
          raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
          updated_at timestamptz NOT NULL DEFAULT now(),
          approved_market_kind text
        );
        CREATE TABLE public.betfan_catalog_outcomes (
          outcome_id bigint NOT NULL,
          event_id bigint NOT NULL,
          game_id bigint NOT NULL,
          outcome_name text NOT NULL,
          outcome_status text,
          raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
          updated_at timestamptz NOT NULL DEFAULT now(),
          approved_selection boolean NOT NULL DEFAULT false
        );
    """)
    conn.execute("""
      DO $roles$
      DECLARE role_name text;
      BEGIN
        FOREACH role_name IN ARRAY ARRAY[
          'predyktor_sts_ingest','predyktor_betfan_ingest',
          'predyktor_efortuna_ingest','predyktor_lvbet_ingest',
          'predyktor_superbet_ingest','predyktor_betclic_ingest'
        ] LOOP
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
            EXECUTE format('CREATE ROLE %I NOLOGIN', role_name);
          END IF;
        END LOOP;
      END $roles$;
    """)


def create_legacy_staging_shape(conn: psycopg.Connection) -> None:
    """Recreate the audited staging shape before the reconciliation migration."""
    create_source_tables(conn)
    conn.execute("""
        CREATE TABLE public.canonical_settlement_profiles (
          settlement_profile_id text PRIMARY KEY,
          canonical_name text NOT NULL,
          description text,
          settlement_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
          source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
          status text NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft','approved','deprecated')),
          definition_version integer NOT NULL DEFAULT 1 CHECK (definition_version > 0),
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.canonical_markets (
          canonical_market_id text PRIMARY KEY,
          sport text NOT NULL,
          discipline text NOT NULL,
          market_family text NOT NULL,
          market_scope text NOT NULL,
          period_type text NOT NULL DEFAULT 'match',
          period_number smallint,
          settlement_profile_id text NOT NULL
            REFERENCES public.canonical_settlement_profiles(settlement_profile_id),
          canonical_name text NOT NULL,
          contract_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
          definition_version integer NOT NULL DEFAULT 1,
          status text NOT NULL DEFAULT 'draft',
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT canonical_markets_check CHECK (
            (period_type = 'set' AND period_number >= 1 AND period_number <= 5)
            OR (period_type <> 'set' AND period_number IS NULL)
          )
        );
        CREATE TABLE public.provider_market_aliases (
          id bigserial PRIMARY KEY,
          provider text NOT NULL,
          source_market_type_id text,
          source_market_code text,
          source_market_name text NOT NULL,
          source_market_name_normalized text NOT NULL,
          source_market_kind text,
          source_specifier_signature jsonb NOT NULL DEFAULT '{}'::jsonb,
          canonical_market_id text REFERENCES public.canonical_markets(canonical_market_id),
          mapping_status text NOT NULL DEFAULT 'pending',
          mapping_method text,
          source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
          mapping_version integer NOT NULL DEFAULT 1,
          review_reason text,
          created_by uuid,
          reviewed_by uuid,
          reviewed_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.canonical_selections (
          canonical_selection_id text PRIMARY KEY,
          selection_family text NOT NULL,
          canonical_name text NOT NULL,
          requires_value boolean NOT NULL DEFAULT false,
          status text NOT NULL DEFAULT 'approved',
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        INSERT INTO public.canonical_selections
          (canonical_selection_id, selection_family, canonical_name, requires_value)
        VALUES
          ('OVER','total_side','Powyżej',false),
          ('UNDER','total_side','Poniżej',false),
          ('PARTICIPANT_A','participant','Zawodnik A',false),
          ('PARTICIPANT_B','participant','Zawodnik B',false),
          ('DRAW','participant','Remis',false),
          ('EXACT_SCORE','score','Dokładny wynik',true);

        CREATE TABLE public.provider_selection_aliases (
          id bigserial PRIMARY KEY,
          provider text NOT NULL,
          source_selection_id text,
          source_selection_name text NOT NULL,
          source_selection_name_normalized text NOT NULL,
          canonical_selection_id text
            REFERENCES public.canonical_selections(canonical_selection_id),
          mapping_status text NOT NULL DEFAULT 'pending',
          mapping_method text,
          source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
          mapping_version integer NOT NULL DEFAULT 1,
          review_reason text,
          created_by uuid,
          reviewed_by uuid,
          reviewed_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          source_market_type_id text
        );

        ALTER TABLE public.tennis_event_markets
          ADD COLUMN canonical_market_id text,
          ADD COLUMN canonical_line numeric(12,4),
          ADD COLUMN canonical_subject_player_id uuid;
        ALTER TABLE public.betfan_catalog_markets
          ADD COLUMN canonical_market_id text,
          ADD COLUMN canonical_line numeric(12,4),
          ADD COLUMN canonical_subject_player_id uuid;
        ALTER TABLE public.tennis_event_outcomes
          ADD COLUMN canonical_selection_id text,
          ADD COLUMN canonical_selection_value text;
        ALTER TABLE public.betfan_catalog_outcomes
          ADD COLUMN canonical_selection_id text,
          ADD COLUMN canonical_selection_value text;

        ALTER TABLE public.tennis_event_markets
          ADD CONSTRAINT tennis_event_markets_canonical_market_fk
          FOREIGN KEY (canonical_market_id) REFERENCES public.canonical_markets(canonical_market_id);
        ALTER TABLE public.betfan_catalog_markets
          ADD CONSTRAINT betfan_catalog_markets_canonical_market_fk
          FOREIGN KEY (canonical_market_id) REFERENCES public.canonical_markets(canonical_market_id);
        ALTER TABLE public.tennis_event_markets
          ADD CONSTRAINT tennis_event_markets_canonical_player_fk
          FOREIGN KEY (canonical_subject_player_id) REFERENCES public.tennis_players(id);
        ALTER TABLE public.betfan_catalog_markets
          ADD CONSTRAINT betfan_catalog_markets_canonical_player_fk
          FOREIGN KEY (canonical_subject_player_id) REFERENCES public.tennis_players(id);
        ALTER TABLE public.tennis_event_outcomes
          ADD CONSTRAINT tennis_event_outcomes_canonical_selection_fk
          FOREIGN KEY (canonical_selection_id) REFERENCES public.canonical_selections(canonical_selection_id);
        ALTER TABLE public.betfan_catalog_outcomes
          ADD CONSTRAINT betfan_catalog_outcomes_canonical_selection_fk
          FOREIGN KEY (canonical_selection_id) REFERENCES public.canonical_selections(canonical_selection_id);
    """)


def apply_migrations(conn: psycopg.Connection) -> None:
    conn.execute(INITIAL.read_text(encoding="utf-8"))
    conn.execute(RECONCILE.read_text(encoding="utf-8"))


def assert_reconciled(conn: psycopg.Connection) -> None:
    columns = conn.execute("""
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('tennis_event_outcomes','betfan_catalog_outcomes')
          AND column_name IN ('canonical_selection_id','canonical_selection_value',
                              'canonical_subject_player_id','canonical_line')
    """).fetchall()
    expected = {
        (table, column)
        for table in ("tennis_event_outcomes", "betfan_catalog_outcomes")
        for column in ("canonical_selection_id", "canonical_selection_value",
                       "canonical_subject_player_id", "canonical_line")
    }
    if set(columns) != expected:
        raise AssertionError(f"Outcome canonical columns differ: {set(columns) ^ expected}")

    selection = conn.execute("""
        SELECT status, selection_family, requires_value
        FROM public.canonical_selections
        WHERE canonical_selection_id = 'PLAYER_SET_HANDICAP'
    """).fetchone()
    if selection != ("approved", "participant_handicap", True):
        raise AssertionError(f"Missing/incorrect PLAYER_SET_HANDICAP seed: {selection}")

    index_exists = conn.execute("""
        SELECT EXISTS (
          SELECT 1 FROM pg_indexes
          WHERE schemaname='public'
            AND tablename='provider_selection_aliases'
            AND indexname='provider_selection_aliases_identity_uq'
            AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
        )
    """).fetchone()[0]
    if not index_exists:
        raise AssertionError("Missing unique provider-selection identity index")

    provider_roles = (
        "predyktor_sts_ingest", "predyktor_betfan_ingest",
        "predyktor_efortuna_ingest", "predyktor_lvbet_ingest",
        "predyktor_superbet_ingest", "predyktor_betclic_ingest",
    )
    for role_name in provider_roles:
        privileges = conn.execute("""
          SELECT
            has_table_privilege(%s, 'public.canonical_markets', 'SELECT'),
            has_table_privilege(%s, 'public.canonical_markets', 'INSERT'),
            has_table_privilege(%s, 'public.canonical_markets', 'UPDATE'),
            has_table_privilege(%s, 'public.canonical_markets', 'DELETE'),
            has_table_privilege(%s, 'public.provider_market_aliases', 'SELECT'),
            has_table_privilege(%s, 'public.provider_market_aliases', 'INSERT'),
            has_table_privilege(%s, 'public.provider_market_aliases', 'UPDATE'),
            has_table_privilege(%s, 'public.provider_market_aliases', 'DELETE')
        """, (role_name,) * 8).fetchone()
        if privileges != (True, False, False, False, True, False, False, False):
            raise AssertionError(f"Provider role {role_name} must have SELECT-only dictionary access: {privileges}")

    constraints = {
        row[0] for row in conn.execute("""
          SELECT conname FROM pg_constraint
          WHERE conrelid='public.canonical_markets'::regclass
        """).fetchall()
    }
    if "canonical_markets_check" in constraints:
        raise AssertionError("Legacy permissive canonical_markets_check was not removed")
    if "canonical_markets_period_number_ck" not in constraints:
        raise AssertionError("Strict canonical market period constraint is missing")

    conn.execute("""
      INSERT INTO public.canonical_settlement_profiles
        (settlement_profile_id, canonical_name)
      VALUES ('migration-test-settlement', 'Migration test')
      ON CONFLICT (settlement_profile_id) DO NOTHING
    """)
    try:
        conn.execute("""
          INSERT INTO public.canonical_markets
            (canonical_market_id, sport, discipline, market_family, market_scope,
             period_type, period_number, settlement_profile_id, canonical_name)
          VALUES
            ('migration-test-invalid-set', 'tennis', 'singles', 'winner', 'set',
             'set', NULL, 'migration-test-settlement', 'Invalid set market')
        """)
    except errors.CheckViolation:
        pass
    else:
        raise AssertionError("Strict period constraint incorrectly accepted a set market with NULL period_number")


class CanonicalMarketDictionaryMigrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not DATABASE_URL:
            raise unittest.SkipTest("Dedicated migration-test database is not configured in this workflow")
        require_isolated_test_database()
        cls.conn = psycopg.connect(DATABASE_URL, autocommit=True)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.conn.close()

    def test_fresh_install_is_complete_and_rerunnable(self) -> None:
        reset_fixture(self.conn)
        create_source_tables(self.conn)
        apply_migrations(self.conn)
        # Re-running both scripts must be idempotent.
        apply_migrations(self.conn)
        assert_reconciled(self.conn)

    def test_upgrade_from_audited_legacy_staging_shape(self) -> None:
        reset_fixture(self.conn)
        create_legacy_staging_shape(self.conn)
        apply_migrations(self.conn)
        # The repair migration must also be independently rerunnable.
        self.conn.execute(RECONCILE.read_text(encoding="utf-8"))
        assert_reconciled(self.conn)


if __name__ == "__main__":
    unittest.main(verbosity=2)
