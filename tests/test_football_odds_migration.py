"""Kursy piłkarskie: prawdziwa migracja, zapis przez rolę bukmachera i rozdzielenie danych (RLS)."""
import json
import os
import unittest
from pathlib import Path

if __name__ != "__main__":  # `unittest discover` w pipeline: test wymaga osobnej bazy
    raise unittest.SkipTest("run directly with TEST_DATABASE_URL")

import psycopg

URL, DB = os.environ["TEST_DATABASE_URL"], "football_odds_test"
ROOT = Path(__file__).resolve().parents[1]
ROLES = [f"predyktor_{p}_ingest" for p in ("sts", "betfan", "efortuna", "lvbet", "superbet", "betclic")] + ["predyktor_pipeline", "predyktor_admin_api"]
MATCH = {"id": "1", "league": "E0", "tournament": "Premier League", "start": "2026-12-26T15:00:00Z", "home": "Arsenal", "away": "Chelsea"}


def reads(**prices):
    return json.dumps([{"match": MATCH, "prices": [{"pick": k, "price": v} for k, v in prices.items()]}])


def denied(c, sql, args=None):
    try:
        with c.transaction():
            c.execute(sql, args)
    except psycopg.errors.InsufficientPrivilege:
        return True
    return False


with psycopg.connect(URL, autocommit=True) as c:
    c.execute(f"DROP DATABASE IF EXISTS {DB}")
    c.execute(f"CREATE DATABASE {DB}")
    for r in ROLES:
        c.execute(f"DO $$ BEGIN CREATE ROLE {r} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
try:
    with psycopg.connect(URL, dbname=DB, autocommit=True) as c:
        sql = (ROOT / "migrations/20261223_football_odds.sql").read_text()
        c.execute(sql)
        c.execute(sql)  # powtórne wykonanie jest bezpieczne
        save = "SELECT * FROM public.football_save_odds(%s, %s::jsonb)"
        c.execute("SET ROLE predyktor_superbet_ingest")
        assert c.execute(save, ("superbet", reads(home=1.5, draw=4.2, over25=1.8))).fetchone() == (1, 3, 3)
        assert c.execute(save, ("superbet", reads(home=1.5, draw=4.2, over25=1.8))).fetchone() == (1, 3, 0)
        assert c.execute(save, ("superbet", reads(home=1.4, draw=4.2, over25=None))).fetchone() == (1, 2, 1)
        rows = dict((r[0], r[1:]) for r in c.execute("SELECT pick, price::float, open_price::float, active FROM football_odds").fetchall())
        assert rows == {"home": (1.4, 1.5, True), "draw": (4.2, 4.2, True), "over25": (1.8, 1.8, False)}, rows
        assert c.execute("SELECT count(*) FROM football_odds_history").fetchone()[0] == 4
        assert denied(c, save, ("sts", reads(home=2.0))), "superbet nie może pisać jako sts"
        assert denied(c, "DELETE FROM football_odds"), "bukmacher nie usuwa"
        c.execute("SET ROLE predyktor_sts_ingest")
        assert c.execute("SELECT count(*) FROM football_odds").fetchone()[0] == 0, "obce kursy niewidoczne"
        c.execute("SET ROLE predyktor_pipeline")
        assert c.execute("SELECT count(*) FROM football_odds").fetchone()[0] == 3
        c.execute("INSERT INTO football_results(source, source_match_id, league, match_date, home, away, hg, ag) VALUES ('api-football','9','E0','2026-12-20','A','B',1,0)")
        assert denied(c, "UPDATE football_odds SET price = 9")
        c.execute("RESET ROLE")
        extra = (ROOT / "migrations/20261223_football_predictions.sql").read_text()
        c.execute(extra); c.execute(extra)
        c.execute("SET ROLE predyktor_pipeline")
        c.execute("INSERT INTO football_predictions(provider, provider_match_id, model, home_team, away_team, p_home, p_away, p_over25, p_under25, p_btts_yes, p_btts_no) VALUES ('superbet','1','v1','A','B',.5,.2,.5,.5,.5,.5)")
        c.execute("INSERT INTO football_signals(provider, provider_match_id, model, type, pick, price) VALUES ('superbet','1','v1','odds_drop','over25',1.8)")
        c.execute("UPDATE football_predictions SET hg = 1, ag = 0, settled_at = now()")
        assert denied(c, "UPDATE football_signals SET price = 9"), "kurs z chwili sygnału jest niezmienny"
        try:
            with c.transaction():
                c.execute("INSERT INTO football_signals(provider, provider_match_id, model, type, pick, price) VALUES ('superbet','1','v1','odds_drop','draw',3)")
            raise AssertionError("remis nie może być sygnałem")
        except psycopg.errors.CheckViolation:
            pass
        c.execute("SET ROLE predyktor_superbet_ingest")
        assert denied(c, "SELECT * FROM football_predictions"), "bukmacher nie czyta prognoz"
        c.execute("SET ROLE predyktor_admin_api")
        assert c.execute("SELECT count(*) FROM football_signals").fetchone()[0] == 1 and denied(c, "DELETE FROM football_predictions")
        assert c.execute("SELECT count(*) FROM football_results").fetchone()[0] == 1
        c.execute("RESET ROLE")
        c.execute((ROOT / "migrations/20261223_football_predictions.rollback.sql").read_text())
        c.execute((ROOT / "migrations/20261223_football_odds.rollback.sql").read_text())
        assert c.execute("SELECT count(*) FROM pg_tables WHERE tablename LIKE 'football%'").fetchone()[0] == 0
    print("football odds migration: OK")
finally:
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {DB}")
