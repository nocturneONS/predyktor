#!/usr/bin/env python3
"""Tests for 20261218_published_tips_immutability_and_entitlements.sql.

Runs only against a dedicated CI database (name must contain 'migration_test').
"""
from __future__ import annotations

import os
import unittest
from pathlib import Path
from urllib.parse import urlparse

import psycopg
from psycopg import errors
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
FOUNDATION = ROOT / "db" / "migrations" / "20261215_published_tips_foundation.sql"
MIGRATION = ROOT / "migrations" / "20261218_published_tips_immutability_and_entitlements.sql"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "")

ADMIN = "00000000-0000-0000-0000-0000000000ad"
PREMIUM = "00000000-0000-0000-0000-0000000000bb"
EVENT = "00000000-0000-0000-0000-0000000000e1"

FIXTURE = f"""
DROP TABLE IF EXISTS public.published_tip_revisions, public.published_tip_audit,
  public.published_tip_settlements, public.published_tips CASCADE;
DROP SCHEMA IF EXISTS app_private CASCADE;
DROP TABLE IF EXISTS public.tennis_events CASCADE;
CREATE SCHEMA app_private;
CREATE TABLE app_private.user_profiles (auth_user_id uuid PRIMARY KEY, role text NOT NULL);
CREATE TABLE public.tennis_events (id uuid PRIMARY KEY);
INSERT INTO app_private.user_profiles VALUES ('{ADMIN}', 'admin'), ('{PREMIUM}', 'premium');
INSERT INTO public.tennis_events VALUES ('{EVENT}');
"""


class PublishedTipsImmutabilityTest(unittest.TestCase):
    conn: psycopg.Connection

    @classmethod
    def setUpClass(cls) -> None:
        if not DATABASE_URL:
            raise unittest.SkipTest("Dedicated migration-test database is not configured in this workflow")
        if "migration_test" not in urlparse(DATABASE_URL).path:
            raise RuntimeError("TEST_DATABASE_URL must point to a *migration_test* database")
        cls.conn = psycopg.connect(DATABASE_URL, autocommit=True)
        cls.conn.execute(FIXTURE)
        cls.conn.execute(FOUNDATION.read_text(encoding="utf-8"))
        cls.conn.execute(MIGRATION.read_text(encoding="utf-8"))
        cls.conn.execute(MIGRATION.read_text(encoding="utf-8"))  # re-runnable

    @classmethod
    def tearDownClass(cls) -> None:
        cls.conn.close()

    def tip(self, key: str, status: str = "published") -> str:
        tip_id = self.conn.execute(
            "INSERT INTO public.published_tips (event_id, source_model_family, tip_type, market_key, selection_key,"
            " publication_snapshot, idempotency_key, created_by) VALUES (%s, 'manual', 'standard', 'TENNIS_MATCH_WINNER',"
            " 'PARTICIPANT_A', %s, %s, %s) RETURNING id::text",
            (EVENT, Jsonb({"odds": 1.9}), key, ADMIN),
        ).fetchone()[0]
        if status != "draft":
            self.conn.execute("UPDATE public.published_tips SET status='published', published_at=now() WHERE id=%s", (tip_id,))
        if status == "settled":
            self.conn.execute("UPDATE public.published_tips SET status='settled' WHERE id=%s", (tip_id,))
        return tip_id

    def test_draft_is_freely_editable(self) -> None:
        tip_id = self.tip("draft-1", "draft")
        self.conn.execute("UPDATE public.published_tips SET selection_key='PARTICIPANT_B' WHERE id=%s", (tip_id,))
        self.conn.execute("DELETE FROM public.published_tips WHERE id=%s", (tip_id,))

    def test_published_content_is_immutable(self) -> None:
        tip_id = self.tip("pub-1")
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("UPDATE public.published_tips SET selection_key='PARTICIPANT_B' WHERE id=%s", (tip_id,))
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("UPDATE public.published_tips SET access_tier='premium' WHERE id=%s", (tip_id,))
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("DELETE FROM public.published_tips WHERE id=%s", (tip_id,))

    def test_status_transitions(self) -> None:
        tip_id = self.tip("pub-2")
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("UPDATE public.published_tips SET status='draft' WHERE id=%s", (tip_id,))
        self.conn.execute("UPDATE public.published_tips SET status='withdrawn' WHERE id=%s", (tip_id,))
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("UPDATE public.published_tips SET status='published' WHERE id=%s", (tip_id,))
        settled = self.tip("pub-3", "settled")
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("UPDATE public.published_tips SET status='withdrawn' WHERE id=%s", (settled,))
        self.conn.execute("UPDATE public.published_tips SET updated_at=now() WHERE id=%s", (settled,))

    def test_correction_is_versioned_and_audited(self) -> None:
        tip_id = self.tip("pub-4")
        first = self.conn.execute(
            "SELECT revision, changed_fields FROM app_private.correct_published_tip(%s, %s, %s, %s)",
            (tip_id, Jsonb({"analysis_text": "Nowa analiza", "publication_snapshot": {"odds": 1.85}}), "literówka w kursie", ADMIN),
        ).fetchone()
        self.assertEqual(first[0], 1)
        self.assertEqual(sorted(first[1]), ["analysis_text", "publication_snapshot"])
        second = self.conn.execute(
            "SELECT revision FROM app_private.correct_published_tip(%s, %s, %s, %s)",
            (tip_id, Jsonb({"analysis_text": "Druga wersja"}), "uzupełnienie", ADMIN),
        ).fetchone()
        self.assertEqual(second[0], 2)
        row = self.conn.execute("SELECT analysis_text, publication_snapshot FROM public.published_tips WHERE id=%s", (tip_id,)).fetchone()
        self.assertEqual(row, ("Druga wersja", {"odds": 1.85}))
        before = self.conn.execute(
            "SELECT before_state FROM public.published_tip_revisions WHERE tip_id=%s AND revision=1", (tip_id,)).fetchone()[0]
        self.assertEqual(before["publication_snapshot"], {"odds": 1.9})
        audits = self.conn.execute(
            "SELECT count(*) FROM public.published_tip_audit WHERE tip_id=%s AND action='corrected'", (tip_id,)).fetchone()[0]
        self.assertEqual(audits, 2)
        # The guard is back on after the function returns.
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("UPDATE public.published_tips SET analysis_text='x' WHERE id=%s", (tip_id,))

    def test_correction_rejects_bad_input(self) -> None:
        tip_id = self.tip("pub-5")
        for changes, reason in (({"access_tier": "premium"}, "r"), ({"analysis_text": "a"}, " "),
                                ({}, "r"), ({"market_key": None}, "r")):
            with self.assertRaises((errors.InvalidParameterValue, errors.RaiseException)):
                self.conn.execute("SELECT * FROM app_private.correct_published_tip(%s, %s, %s, %s)",
                                  (tip_id, Jsonb(changes), reason, ADMIN))
        draft = self.tip("draft-2", "draft")
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("SELECT * FROM app_private.correct_published_tip(%s, %s, %s, %s)",
                              (draft, Jsonb({"analysis_text": "a"}), "r", ADMIN))

    def test_premium_role_backfilled_to_entitlement(self) -> None:
        row = self.conn.execute(
            "SELECT plan, valid_until, source FROM app_private.user_entitlements WHERE auth_user_id=%s", (PREMIUM,)).fetchone()
        self.assertEqual(row, ("premium", None, "admin"))
        self.assertIsNone(self.conn.execute(
            "SELECT 1 FROM app_private.user_entitlements WHERE auth_user_id=%s", (ADMIN,)).fetchone())


if __name__ == "__main__":
    unittest.main(verbosity=2)
