"""Przenoszenie danych: prawdziwa migracja, granice wieku, zgodność liczb i to, co musi zostać w bazie."""
import os
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

if __name__ != "__main__":  # `unittest discover` w pipeline: test wymaga osobnej bazy
    raise unittest.SkipTest("run directly with TEST_DATABASE_URL")

import psycopg

URL, DB = os.environ["TEST_DATABASE_URL"], "retention_test"
ROOT = Path(__file__).resolve().parents[1]
ROLES = [f"predyktor_{p}_ingest" for p in ("sts", "betfan", "efortuna", "lvbet", "superbet", "betclic")] + ["predyktor_pipeline", "predyktor_admin_api", "predyktor_snapshot_publisher"]
STUB = """
CREATE SCHEMA app_private;
CREATE TABLE tennis_events(id int PRIMARY KEY, scheduled_at timestamptz);
CREATE TABLE tennis_event_provider_ids(id bigint PRIMARY KEY, event_id int REFERENCES tennis_events ON DELETE CASCADE, provider text, provider_event_id text);
CREATE TABLE tennis_event_markets(id bigint PRIMARY KEY, event_provider_id bigint REFERENCES tennis_event_provider_ids ON DELETE CASCADE, market_name text, market_kind text, approved_market_kind text);
CREATE TABLE tennis_event_outcomes(id bigint PRIMARY KEY, market_id bigint REFERENCES tennis_event_markets ON DELETE CASCADE, odds numeric);
CREATE TABLE tennis_event_odds_first_update(outcome_id bigint PRIMARY KEY REFERENCES tennis_event_outcomes ON DELETE CASCADE, first_update_odds numeric);
CREATE TABLE tennis_event_odds_history(id bigserial PRIMARY KEY, outcome_id bigint REFERENCES tennis_event_outcomes ON DELETE CASCADE, odds numeric, observed_at timestamptz DEFAULT now());
CREATE TABLE settlement_checks(id bigserial, checked_at timestamptz);
CREATE TABLE prediction_runs(id bigserial, finished_at timestamptz);
GRANT USAGE ON SCHEMA app_private TO predyktor_snapshot_publisher;
"""
today = datetime.now(timezone.utc).date()
old, edge = today - timedelta(days=15), today - timedelta(days=14)


def refused(c, sql, args):
    try:
        with c.transaction():
            c.execute(sql, args)
    except psycopg.Error as e:
        return str(e).split(":")[0].split("\n")[0]
    return None


with psycopg.connect(URL, autocommit=True) as c:
    c.execute(f"DROP DATABASE IF EXISTS {DB}")
    c.execute(f"CREATE DATABASE {DB}")
    for r in ROLES:
        c.execute(f"DO $$ BEGIN CREATE ROLE {r} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
try:
    with psycopg.connect(URL, dbname=DB, autocommit=True) as c:
        c.execute(STUB)
        c.execute((ROOT / "migrations/20261223_football_odds.sql").read_text())
        sql = (ROOT / "migrations/20261223_data_retention.sql").read_text()
        c.execute(sql); c.execute(sql)
        for i, day in ((1, old), (2, edge)):
            c.execute("INSERT INTO tennis_events VALUES (%s, %s)", (i, f"{day}T23:30:00Z"))
            c.execute("INSERT INTO tennis_event_provider_ids VALUES (%s, %s, 'sts', 'x')", (i, i))
            # 0: używany po zatwierdzeniu, 1: używany po rodzaju, 2: nieużywany, 3: bez rodzaju
            for k, (kind, ok) in enumerate((("47", "total_games"), ("match_winner", None), ("handicap", None), (None, None))):
                m = i * 10 + k
                c.execute("INSERT INTO tennis_event_markets VALUES (%s, %s, 'M', %s, %s)", (m, i, kind, ok))
                for o in (1, 2):
                    c.execute("INSERT INTO tennis_event_outcomes VALUES (%s, %s, 1.5)", (m * 10 + o, m))
                    c.execute("INSERT INTO tennis_event_odds_first_update VALUES (%s, 1.4)", (m * 10 + o,))
                    c.execute("INSERT INTO tennis_event_odds_history(outcome_id, odds) VALUES (%s, 1.4), (%s, 1.5)", (m * 10 + o,) * 2)
        far = today - timedelta(days=91)
        for mid, day in (("a", far), ("b", today - timedelta(days=90))):
            c.execute("INSERT INTO football_matches(provider, provider_match_id, league, tournament, start_at, home, away) VALUES ('superbet', %s, 'E0', 'PL', %s, 'H', 'A')", (mid, f"{day}T15:00:00Z"))
            c.execute("INSERT INTO football_odds VALUES ('superbet', %s, 'home', 1.5, true, 1.7, now(), now(), now())", (mid,))
            c.execute("INSERT INTO football_odds_history VALUES ('superbet', %s, 'home', 1.7, now()), ('superbet', %s, 'home', 1.5, now() + interval '1 s')", (mid, mid))
        c.execute("INSERT INTO settlement_checks(checked_at) VALUES (now() - interval '91 days'), (now() - interval '89 days')")
        c.execute("INSERT INTO prediction_runs(finished_at) VALUES (now() - interval '91 days'), (NULL)")

        c.execute("SET ROLE predyktor_snapshot_publisher")
        days = lambda k: [r[0] for r in c.execute("SELECT * FROM app_private.retention_days(%s)", (k,)).fetchall()]
        assert days("unused_markets") == [old] and days("football_history") == [far]
        rows = [r[0] for r in c.execute("SELECT payload FROM app_private.retention_rows('unused_markets', %s)", (old,)).fetchall()]
        assert [r["id"] for r in rows] == [12, 13] and all(len(o["history"]) == 2 and o["first_update"]["first_update_odds"] == 1.4 for r in rows for o in r["outcomes"])
        prune = "SELECT app_private.retention_prune(%s, %s, %s, %s)"
        assert refused(c, prune, ("unused_markets", old, 2, 3)) == "retention_archive_mismatch"
        assert refused(c, prune, ("unused_markets", old, None, None)) == "retention_archive_mismatch"
        assert refused(c, prune, ("unused_markets", edge, 2, 4)) == "retention_day_too_recent"
        assert refused(c, prune, ("football_history", today - timedelta(days=90), 1, 2)) == "retention_day_too_recent"
        assert refused(c, "DELETE FROM tennis_event_markets WHERE id = %s", (12,)), "publikator nie usuwa bezpośrednio"
        assert c.execute(prune, ("unused_markets", old, 2, 4)).fetchone()[0] == 4
        assert c.execute(prune, ("football_history", far, 1, 2)).fetchone()[0] == 2
        assert c.execute("SELECT app_private.retention_prune_logs()").fetchone()[0] == 2
        c.execute("RESET ROLE")
        one = lambda q: c.execute(q).fetchone()[0]
        assert [r[0] for r in c.execute("SELECT id FROM tennis_event_markets ORDER BY id")] == [10, 11, 20, 21, 22, 23]
        assert one("SELECT count(*) FROM tennis_event_odds_history") == 24 and one("SELECT count(*) FROM tennis_events") == 2
        assert one("SELECT count(*) FROM football_odds WHERE provider_match_id = 'a' AND open_price = 1.7 AND price = 1.5") == 1
        assert one("SELECT count(*) FROM football_odds_history") == 2
        assert one("SELECT count(*) FROM settlement_checks") == 1 and one("SELECT count(*) FROM prediction_runs") == 1
        assert one("SELECT count(*) FROM app_private.retention_log") == 3
        c.execute((ROOT / "migrations/20261223_data_retention.rollback.sql").read_text())
    print("data retention migration: OK")
finally:
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {DB}")
