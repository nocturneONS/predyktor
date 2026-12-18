#!/usr/bin/env python3
"""Tests for 20261218_owltips_phase1_history_contract_grants.sql (OwlTips OT-11/12/13/15).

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
MIGRATIONS = [
    ROOT / "db" / "migrations" / "20261215_published_tips_foundation.sql",
    ROOT / "migrations" / "20261218_published_tips_immutability_and_entitlements.sql",
    ROOT / "migrations" / "20261218_owltips_phase1_history_contract_grants.sql",
]
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "")
ADMIN = "00000000-0000-0000-0000-0000000000ad"
PREM = "00000000-0000-0000-0000-0000000000bb"
FREE = "00000000-0000-0000-0000-0000000000cc"
EVENT = "00000000-0000-0000-0000-0000000000e1"
PA = "00000000-0000-0000-0000-00000000000a"
PB = "00000000-0000-0000-0000-00000000000b"
GOOD = {"odds": 1.9, "odds_source": "sts", "canonical_market_id": "TENNIS_MATCH_WINNER", "selection_label": "Kicker"}

FIXTURE = f"""
DROP TABLE IF EXISTS public.published_tip_revisions, public.published_tip_audit,
  public.published_tip_settlements, public.published_tips CASCADE;
DROP VIEW IF EXISTS public.published_tip_history;
DROP SCHEMA IF EXISTS app_private CASCADE;
DROP TABLE IF EXISTS public.tennis_events, public.tennis_players CASCADE;
CREATE SCHEMA app_private;
CREATE TABLE app_private.user_profiles (auth_user_id uuid PRIMARY KEY, role text NOT NULL, display_name text);
CREATE TABLE public.tennis_players (id uuid PRIMARY KEY, display_name text);
CREATE TABLE public.tennis_events (id uuid PRIMARY KEY, player_a_id uuid, player_b_id uuid, scheduled_at timestamptz,
  tournament_name text, competition_label text, surface text);
INSERT INTO app_private.user_profiles VALUES ('{ADMIN}', 'admin', 'Admin'), ('{PREM}', 'premium', 'P'), ('{FREE}', 'user', 'F');
INSERT INTO public.tennis_players VALUES ('{PA}', 'Kicker Nicolas'), ('{PB}', 'Boscardin Dias Pedro');
INSERT INTO public.tennis_events VALUES ('{EVENT}', '{PA}', '{PB}', now(), 'Lima', 'CHALLENGER', 'clay');
"""


class OwlTipsPhase1Test(unittest.TestCase):
    conn: psycopg.Connection

    @classmethod
    def setUpClass(cls) -> None:
        if not DATABASE_URL:
            raise unittest.SkipTest("Dedicated migration-test database is not configured in this workflow")
        if "migration_test" not in urlparse(DATABASE_URL).path:
            raise RuntimeError("TEST_DATABASE_URL must point to a *migration_test* database")
        cls.conn = psycopg.connect(DATABASE_URL, autocommit=True)
        cls.conn.execute(FIXTURE)
        for path in MIGRATIONS[:2]:
            cls.conn.execute(path.read_text(encoding="utf-8"))
        cls.conn.execute(MIGRATIONS[2].read_text(encoding="utf-8"))
        cls.conn.execute(MIGRATIONS[2].read_text(encoding="utf-8"))  # re-runnable

    @classmethod
    def tearDownClass(cls) -> None:
        cls.conn.close()

    def draft(self, key: str, snapshot: dict, tier: str = "free") -> str:
        return self.conn.execute(
            "INSERT INTO public.published_tips (event_id, source_model_family, tip_type, market_key, selection_key,"
            " access_tier, publication_snapshot, analysis_text, idempotency_key, created_by)"
            " VALUES (%s,'manual','standard','TENNIS_MATCH_WINNER','PARTICIPANT_A',%s,%s,'Analiza',%s,%s) RETURNING id::text",
            (EVENT, tier, Jsonb(snapshot), key, ADMIN)).fetchone()[0]

    def publish(self, tip_id: str) -> None:
        self.conn.execute("UPDATE public.published_tips SET status='published', published_at=now() WHERE id=%s", (tip_id,))

    def settle(self, tip_id: str, result: str, void_reason: str | None = None) -> None:
        self.conn.execute("INSERT INTO public.published_tip_settlements (tip_id, revision, result, source, void_reason)"
                          " VALUES (%s, (SELECT COALESCE(max(revision),0)+1 FROM public.published_tip_settlements WHERE tip_id=%s), %s, 'official', %s)",
                          (tip_id, tip_id, result, void_reason))
        self.conn.execute("UPDATE public.published_tips SET status='settled' WHERE id=%s AND status='published'", (tip_id,))

    # OT-11
    def test_publication_requires_complete_snapshot(self) -> None:
        for key, snap in (("s1", {}), ("s2", {**GOOD, "odds": 1}), ("s3", {**GOOD, "odds_source": ""}),
                          ("s4", {k: v for k, v in GOOD.items() if k != "canonical_market_id"}),
                          ("s5", {k: v for k, v in GOOD.items() if k != "selection_label"})):
            tip = self.draft(key, snap)
            with self.assertRaises(errors.CheckViolation, msg=key):
                self.publish(tip)
        self.publish(self.draft("s6", GOOD))
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute(
                "INSERT INTO public.published_tips (event_id, source_model_family, tip_type, market_key, selection_key,"
                " publication_snapshot, idempotency_key, created_by, status, published_at)"
                " VALUES (%s,'manual','standard','M','S','{}'::jsonb,'direct',%s,'published',now())", (EVENT, ADMIN))

    def test_publication_odds_cannot_be_corrected(self) -> None:
        tip = self.draft("o1", GOOD)
        self.publish(tip)
        with self.assertRaises(errors.CheckViolation):
            self.conn.execute("SELECT * FROM app_private.correct_published_tip(%s,%s,'zmiana kursu',%s)",
                              (tip, Jsonb({"publication_snapshot": {**GOOD, "odds": 2.5}}), ADMIN))
        rev = self.conn.execute("SELECT revision FROM app_private.correct_published_tip(%s,%s,'opis',%s)",
                                (tip, Jsonb({"publication_snapshot": {**GOOD, "selection_label": "Kicker N."}}), ADMIN)).fetchone()[0]
        self.assertEqual(rev, 1)

    # OT-12
    def test_void_needs_reason(self) -> None:
        tip = self.draft("v1", GOOD)
        self.publish(tip)
        with self.assertRaises(errors.CheckViolation):
            self.settle(tip, "void")
        with self.assertRaises(errors.CheckViolation):
            self.settle(tip, "won", "retirement")
        self.settle(tip, "void", "retirement")

    # OT-13
    def test_history_is_complete_and_frozen(self) -> None:
        won = self.draft("h-won", GOOD); self.publish(won); self.settle(won, "won")
        lost = self.draft("h-lost", GOOD, "premium"); self.publish(lost); self.settle(lost, "lost")
        void = self.draft("h-void", GOOD); self.publish(void); self.settle(void, "void", "cancelled")
        open_tip = self.draft("h-open", GOOD); self.publish(open_tip)
        withdrawn = self.draft("h-wd", GOOD); self.publish(withdrawn)
        self.conn.execute("UPDATE public.published_tips SET status='withdrawn' WHERE id=%s", (withdrawn,))
        self.conn.execute("INSERT INTO public.published_tip_audit (tip_id, actor_user_id, action, reason) VALUES (%s,%s,'withdrawn','kontuzja')",
                          (withdrawn, ADMIN))
        rows = {r[0]: r[1:] for r in self.conn.execute(
            "SELECT id::text, status, result, void_reason, access_tier, publication_odds, odds_source, author, version, withdrawal_reason"
            " FROM public.published_tip_history").fetchall()}
        self.assertNotIn(open_tip, rows)  # current tips are not history
        self.assertEqual(rows[lost][:2], ("settled", "lost"))
        self.assertEqual(rows[lost][3], "premium")  # premium tips enter the history after settlement
        self.assertEqual(rows[void][1:3], ("void", "cancelled"))
        self.assertEqual(float(rows[won][4]), 1.9)
        self.assertEqual(rows[won][5:8], ("sts", "Admin", 1))
        self.assertEqual(rows[withdrawn][0], "withdrawn")
        self.assertEqual(rows[withdrawn][8], "kontuzja")

    # OT-15
    def test_grants_drive_entitlements(self) -> None:
        # the legacy premium row was migrated into a grant
        self.assertEqual(self.conn.execute("SELECT count(*) FROM app_private.entitlement_grants WHERE auth_user_id=%s AND source='migration'",
                                           (PREM,)).fetchone()[0], 1)
        row = self.conn.execute("SELECT plan, valid_until FROM app_private.admin_set_premium(%s, now() + interval '7 days', 'test', %s)",
                                (FREE, ADMIN)).fetchone()
        self.assertEqual(row[0], "premium")
        self.assertIsNotNone(row[1])
        # a second grant replaces the first instead of stacking twice
        self.conn.execute("SELECT * FROM app_private.admin_set_premium(%s, NULL, 'lifetime', %s)", (FREE, ADMIN))
        active = self.conn.execute("SELECT count(*) FROM app_private.entitlement_grants WHERE auth_user_id=%s AND revoked_at IS NULL",
                                   (FREE,)).fetchone()[0]
        self.assertEqual(active, 1)
        self.assertEqual(self.conn.execute("SELECT plan, valid_until FROM app_private.user_entitlements WHERE auth_user_id=%s",
                                           (FREE,)).fetchone(), ("premium", None))
        row = self.conn.execute("SELECT plan FROM app_private.admin_revoke_premium(%s, 'koniec', %s)", (FREE, ADMIN)).fetchone()
        self.assertEqual(row[0], "free")
        actions = [r[0] for r in self.conn.execute(
            "SELECT action FROM app_private.entitlement_audit WHERE auth_user_id=%s AND action <> 'recomputed' ORDER BY id", (FREE,))]
        self.assertEqual(actions, ["granted", "granted", "revoked"])
        with self.assertRaises(errors.InvalidParameterValue):
            self.conn.execute("SELECT * FROM app_private.admin_set_premium(%s, NULL, ' ', %s)", (FREE, ADMIN))
        with self.assertRaises(errors.InvalidParameterValue):
            self.conn.execute("SELECT * FROM app_private.admin_set_premium(%s, now() - interval '1 day', 'x', %s)", (FREE, ADMIN))

    def test_expired_grant_returns_to_free(self) -> None:
        self.conn.execute("INSERT INTO app_private.entitlement_grants (auth_user_id, source, starts_at, ends_at, reason)"
                          " VALUES (%s, 'admin', now() - interval '10 days', now() - interval '1 day', 'old')", (ADMIN,))
        self.assertEqual(self.conn.execute("SELECT plan FROM app_private.recompute_entitlement(%s)", (ADMIN,)).fetchone()[0], "free")


if __name__ == "__main__":
    unittest.main(verbosity=2)
