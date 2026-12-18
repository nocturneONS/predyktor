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
    ROOT / "migrations" / "20261218_canonical_alias_efortuna_nbsp.sql",
    ROOT / "migrations" / "20261218_canonical_winner_selections.sql",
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
  public.tennis_events, public.tennis_player_aliases, public.tennis_players CASCADE;
CREATE TABLE public.tennis_players (id uuid PRIMARY KEY, display_name text, merged_into_player_id uuid);
CREATE TABLE public.tennis_player_aliases (id bigserial PRIMARY KEY, player_id uuid, normalized_alias text, status text);
CREATE TABLE public.tennis_events (id uuid PRIMARY KEY, player_a_id uuid, player_b_id uuid);
CREATE TABLE public.tennis_event_provider_ids (id bigserial PRIMARY KEY, provider text NOT NULL, event_id uuid);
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
INSERT INTO public.tennis_players (id, display_name) VALUES
  ('00000000-0000-0000-0000-00000000000a', 'Kicker Nicolas'),
  ('00000000-0000-0000-0000-00000000000b', 'Boscardin Dias Pedro'),
  ('00000000-0000-0000-0000-0000000000c1', 'Pliskova Karolina'),
  ('00000000-0000-0000-0000-0000000000c2', 'Pliskova Kristyna');
INSERT INTO public.tennis_player_aliases (player_id, normalized_alias, status) VALUES
  ('00000000-0000-0000-0000-00000000000b', 'pedrinho boscardin', 'confirmed'),
  ('00000000-0000-0000-0000-00000000000a', 'shared alias', 'confirmed'),
  ('00000000-0000-0000-0000-00000000000b', 'shared alias', 'confirmed'),
  ('00000000-0000-0000-0000-00000000000a', 'pending alias', 'pending');
INSERT INTO public.tennis_events (id, player_a_id, player_b_id) VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2');
INSERT INTO public.tennis_event_provider_ids (id, provider, event_id) VALUES
  (1, 'sts', '00000000-0000-0000-0000-0000000000e1'), (2, 'lvbet', '00000000-0000-0000-0000-0000000000e1'),
  (3, 'betfan', '00000000-0000-0000-0000-0000000000e1'), (4, 'betclic', '00000000-0000-0000-0000-0000000000e1'),
  (5, 'efortuna', '00000000-0000-0000-0000-0000000000e1'), (6, 'superbet', '00000000-0000-0000-0000-0000000000e1'),
  (7, 'sts', '00000000-0000-0000-0000-0000000000e2');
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

    def outcome(self, market_id: int, name: str, raw: str = "{}") -> tuple:
        return self.conn.execute(
            "INSERT INTO public.tennis_event_outcomes (market_id, provider_outcome_id, outcome_name, raw_payload) VALUES (%s, %s, %s, %s::jsonb) "
            "RETURNING canonical_selection_id, canonical_selection_value",
            (market_id, name, name, raw),
        ).fetchone()

    def test_winner_selections_by_name(self) -> None:
        self.market(20, 1, "259", "Zwycięzca meczu", None, "match_winner")
        self.assertEqual(self.outcome(20, "Kicker Nicolas"), ("PARTICIPANT_A", None))
        self.assertEqual(self.outcome(20, "Boscardin Dias P."), ("PARTICIPANT_B", None))
        self.market(21, 6, "521", "Zwycięzca", "preselected", "match_winner")
        self.assertEqual(self.outcome(21, "Nicolas Kicker wygra"), ("PARTICIPANT_A", None))
        self.market(22, 5, "ufo:mtyp:0x-01", "Zwycięzca meczu\u00a0(krecz=zwrot)", "PREMATCH", "match_winner")
        # eFortuna "1" is the provider's home side, here our player B.
        self.assertEqual(self.outcome(22, "1", '{"longName": "Boscardin Dias P."}'), ("PARTICIPANT_B", None))
        self.assertEqual(self.outcome(22, "2"), (None, None))
        subject = self.conn.execute(
            "SELECT canonical_subject_player_id::text FROM public.tennis_event_outcomes WHERE market_id = 20 AND outcome_name = 'Kicker Nicolas'"
        ).fetchone()[0]
        self.assertEqual(subject, "00000000-0000-0000-0000-00000000000a")

    def test_winner_ambiguous_or_unknown_stays_untagged(self) -> None:
        self.market(23, 7, "259", "Zwycięzca meczu", None, "match_winner")
        self.assertEqual(self.outcome(23, "Pliskova K."), (None, None))
        self.assertEqual(self.outcome(23, "Pliskova Karolina"), ("PARTICIPANT_A", None))
        self.market(24, 1, "259", "Zwycięzca meczu", None, "match_winner")
        self.assertEqual(self.outcome(24, "Someone Else"), (None, None))
        # An initial cannot reuse a token already matched in full.
        self.assertEqual(self.outcome(24, "Kicker K."), (None, None))

    def test_winner_confirmed_unique_alias(self) -> None:
        self.market(25, 4, "match_winner", "Zwycięzca meczu", "winner", "match_winner")
        self.assertEqual(self.outcome(25, "Pedrinho Boscardin"), ("PARTICIPANT_B", None))
        self.assertEqual(self.outcome(25, "Shared Alias"), (None, None))
        self.assertEqual(self.outcome(25, "Pending Alias"), (None, None))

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
        for path in MIGRATIONS[2:]:
            self.conn.execute(path.read_text(encoding="utf-8"))
        after = self.conn.execute("SELECT count(*) FROM public.provider_market_aliases").fetchone()[0]
        self.assertEqual(before, after)
        self.assertEqual(after, 17)  # 16 reviewed + 1 deprecated eFortuna spelling


if __name__ == "__main__":
    unittest.main(verbosity=2)
