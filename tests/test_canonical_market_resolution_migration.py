#!/usr/bin/env python3
"""Tests for 20261218_canonical_market_aliases_and_resolution.sql.

Runs only against a dedicated CI database (name must contain 'migration_test');
it drops and recreates its own fixture tables.
"""
from __future__ import annotations

import os
import unittest
from pathlib import Path
from urllib.parse import urlparse

import psycopg

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = [
    ROOT / "migrations" / "20261216_canonical_market_dictionary.sql",
    ROOT / "migrations" / "20261217_canonical_market_dictionary_reconcile.sql",
    ROOT / "migrations" / "20261218_canonical_market_aliases_and_resolution.sql",
]
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "")


def require_isolated_test_database() -> None:
    database = urlparse(DATABASE_URL).path.rsplit("/", 1)[-1]
    if not DATABASE_URL or "migration_test" not in database:
        raise RuntimeError("TEST_DATABASE_URL must point to a database whose name contains 'migration_test'.")


FIXTURE = """
DROP TABLE IF EXISTS public.tennis_event_outcomes, public.tennis_event_markets,
  public.betfan_catalog_outcomes, public.betfan_catalog_markets,
  public.provider_selection_aliases, public.provider_market_aliases,
  public.canonical_selections, public.canonical_markets,
  public.canonical_settlement_profiles, public.tennis_event_provider_ids,
  public.tennis_players CASCADE;
CREATE TABLE public.tennis_players (id uuid PRIMARY KEY);
CREATE TABLE public.tennis_event_provider_ids (id bigserial PRIMARY KEY, provider text NOT NULL);
CREATE TABLE public.tennis_event_markets (
  id bigserial PRIMARY KEY, event_provider_id bigint NOT NULL, provider_market_id text NOT NULL,
  market_type_id text, market_name text, market_type_name text, market_kind text,
  specifiers jsonb NOT NULL DEFAULT '{}'::jsonb, raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(), approved_market_kind text);
CREATE TABLE public.tennis_event_outcomes (
  id bigserial PRIMARY KEY, market_id bigint NOT NULL, provider_outcome_id text NOT NULL,
  outcome_name text NOT NULL, odds numeric, previous_odds numeric, display_status text,
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now(),
  approved_selection boolean NOT NULL DEFAULT false);
CREATE TABLE public.betfan_catalog_markets (game_id bigint PRIMARY KEY, approved_market_kind text);
CREATE TABLE public.betfan_catalog_outcomes (outcome_id bigint PRIMARY KEY, game_id bigint);
INSERT INTO public.tennis_event_provider_ids (id, provider) VALUES (1, 'sts'), (2, 'lvbet'), (3, 'betfan'), (4, 'betclic');
"""


class CanonicalResolutionMigrationTest(unittest.TestCase):
    conn: psycopg.Connection

    @classmethod
    def setUpClass(cls) -> None:
        if not DATABASE_URL:
            raise unittest.SkipTest("Dedicated migration-test database is not configured in this workflow")
        require_isolated_test_database()
        cls.conn = psycopg.connect(DATABASE_URL, autocommit=True)
        cls.conn.execute(FIXTURE)
        # Rows that exist before the migration must be tagged by its backfill.
        cls.conn.execute("""
            INSERT INTO public.tennis_event_markets (id, event_provider_id, provider_market_id, market_type_id, market_name, market_kind, specifiers, approved_market_kind)
            VALUES (100, 2, 'pre', '4436', 'Mecz - Suma Gemów', 'Rynki główne', '{"line": 22.5}', 'total_games');
            INSERT INTO public.tennis_event_outcomes (market_id, provider_outcome_id, outcome_name) VALUES
              (100, 'o', 'Powyżej (22.5)'), (100, 'u', 'Poniżej (22.5)');
        """)
        for path in MIGRATIONS:
            cls.conn.execute(path.read_text(encoding="utf-8"))

    @classmethod
    def tearDownClass(cls) -> None:
        cls.conn.close()

    def market(self, market_id: int, provider_id: int, type_id: str, name: str, kind: str | None,
               approved: str | None, specifiers: str = "{}") -> tuple:
        self.conn.execute(
            "INSERT INTO public.tennis_event_markets (id, event_provider_id, provider_market_id, market_type_id, market_name, market_kind, specifiers, approved_market_kind) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s)",
            (market_id, provider_id, str(market_id), type_id, name, kind, specifiers, approved),
        )
        return self.conn.execute(
            "SELECT canonical_market_id, canonical_line FROM public.tennis_event_markets WHERE id = %s", (market_id,)
        ).fetchone()

    def outcome(self, market_id: int, name: str) -> tuple:
        return self.conn.execute(
            "INSERT INTO public.tennis_event_outcomes (market_id, provider_outcome_id, outcome_name) VALUES (%s, %s, %s) "
            "RETURNING canonical_selection_id, canonical_selection_value",
            (market_id, name, name),
        ).fetchone()

    def test_backfill_tags_existing_rows(self) -> None:
        row = self.conn.execute("SELECT canonical_market_id, canonical_line FROM public.tennis_event_markets WHERE id = 100").fetchone()
        self.assertEqual(row[0], "TENNIS_MATCH_TOTAL_GAMES")
        self.assertEqual(float(row[1]), 22.5)
        sel = self.conn.execute("SELECT outcome_name, canonical_selection_id FROM public.tennis_event_outcomes WHERE market_id = 100 ORDER BY outcome_name").fetchall()
        self.assertEqual(sel, [("Poniżej (22.5)", "UNDER"), ("Powyżej (22.5)", "OVER")])

    def test_match_winner_is_tagged(self) -> None:
        self.assertEqual(self.market(1, 1, "259", "Zwycięzca meczu", None, "match_winner"), ("TENNIS_MATCH_WINNER", None))

    def test_total_with_line_and_selections(self) -> None:
        market = self.market(2, 2, "4436", "Mecz - Suma Gemów", "Rynki główne", "total_games", '{"line": 21.5}')
        self.assertEqual(market[0], "TENNIS_MATCH_TOTAL_GAMES")
        self.assertEqual(self.outcome(2, "Powyżej (21.5)"), ("OVER", None))
        self.assertEqual(self.outcome(2, "Poniżej (21.5)"), ("UNDER", None))
        self.assertEqual(self.outcome(2, "Powyżej (22.5)"), (None, None))

    def test_total_without_line_stays_untagged(self) -> None:
        self.assertEqual(self.market(3, 2, "4436", "Mecz - Suma Gemów", "Rynki główne", "total_games"), (None, None))

    def test_classifier_rejection_wins(self) -> None:
        self.assertEqual(self.market(4, 3, "47", "1. set - liczba gemów", "47", None, '{"line": "9.5"}'), (None, None))
        # Known alias but the classifier labels it differently: families must agree.
        self.assertEqual(self.market(5, 2, "4162", "Zwycięzca meczu", "Rynki główne", "total_games", '{"line": 2.5}'), (None, None))

    def test_set_score_values(self) -> None:
        self.assertEqual(self.market(6, 4, "exact_set_score", "Wynik w setach", "correct_score", "correct_score")[0], "TENNIS_MATCH_SET_SCORE")
        self.assertEqual(self.outcome(6, "2 - 0"), ("EXACT_SCORE", "2-0"))
        self.assertEqual(self.outcome(6, "1-2"), ("EXACT_SCORE", "1-2"))
        self.assertEqual(self.outcome(6, "1-1"), (None, None))

    def test_newer_pending_version_untags(self) -> None:
        self.market(7, 1, "259", "Zwycięzca meczu", None, "match_winner")
        self.conn.execute("""
            INSERT INTO public.provider_market_aliases (provider, source_market_type_id, source_market_name, source_market_name_normalized,
              source_market_kind, canonical_market_id, mapping_status, mapping_version)
            VALUES ('sts', '259', 'Zwycięzca meczu', 'zwycięzca meczu', NULL, NULL, 'pending', 99)
        """)
        try:
            self.conn.execute("UPDATE public.tennis_event_markets SET market_name = market_name WHERE id = 7")
            row = self.conn.execute("SELECT canonical_market_id FROM public.tennis_event_markets WHERE id = 7").fetchone()
            self.assertIsNone(row[0])
        finally:
            self.conn.execute("DELETE FROM public.provider_market_aliases WHERE mapping_version = 99")

    def test_rerun_adds_no_aliases(self) -> None:
        before = self.conn.execute("SELECT count(*) FROM public.provider_market_aliases").fetchone()[0]
        self.conn.execute(MIGRATIONS[-1].read_text(encoding="utf-8"))
        after = self.conn.execute("SELECT count(*) FROM public.provider_market_aliases").fetchone()[0]
        self.assertEqual(before, after)
        self.assertEqual(after, 16)


if __name__ == "__main__":
    unittest.main(verbosity=2)
