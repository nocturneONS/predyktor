"""Automatyczne rozliczanie typów: prawdziwa migracja na minimalnych tabelach, w osobnej bazie."""
import json
import os
import unittest
from pathlib import Path

if __name__ != "__main__":  # `unittest discover` w pipeline: test wymaga osobnej bazy
    raise unittest.SkipTest("run directly with TEST_DATABASE_URL")

import psycopg

URL = os.environ["TEST_DATABASE_URL"]
DB = "auto_settle_test"
ROOT = Path(__file__).resolve().parents[1]
STUB = """
CREATE SCHEMA app_private;
CREATE TABLE tennis_players(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text);
CREATE TABLE tennis_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_a_id uuid, player_b_id uuid, metadata jsonb DEFAULT '{}');
CREATE TABLE published_tips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, status text, market_key text, selection_key text, line_value numeric, updated_at timestamptz);
CREATE TABLE published_tip_settlements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tip_id uuid, revision int, result text, official_result jsonb, source text, reason text, void_reason text, UNIQUE(tip_id,revision));
CREATE TABLE published_tip_audit(id bigserial, tip_id uuid, actor_user_id uuid, action text, after_state jsonb, reason text);
"""
W, G, S = "TENNIS_MATCH_WINNER", "TENNIS_MATCH_TOTAL_GAMES", "TENNIS_MATCH_TOTAL_SETS"


def res(**k):
    return {"result_type": "regular", "source": "WTA", "source_status": "final", "winner_side": "A",
            "winner_name": "Ekaterina Alexandrova", "set_score_a": 2, "set_score_b": 1, "score_raw": "7-6(5) 4-6 6-3", **k}


CASES = [
    (W, "player_a", None, res(), ("won", None)),
    (W, "player_b", None, res(), ("lost", None)),
    (G, "under", 22.5, res(), ("lost", None)),
    (G, "over", 31.5, res(), ("won", None)),
    (G, "over", 32, res(), ("void", "other")),
    (G, "over", 32.5, res(score_raw="7-6(8-6) 4-6 6-3"), ("lost", None)),
    (S, "over", 2.5, res(), ("won", None)),
    (W, "player_a", None, res(result_type="retirement"), ("void", "retirement")),
    (G, "over", 20.5, res(result_type="walkover"), ("void", "walkover")),
    (W, "player_a", None, res(result_type="cancelled"), ("void", "cancelled")),
    (W, "player_b", None, res(winner_side="B", winner_name="Garland J.", set_score_a=2, set_score_b=0), ("won", None)),
    # niepewne -> bez rozliczenia
    (W, "player_a", None, res(winner_name="Joanna Garland"), None),
    (W, "player_a", None, res(winner_name="Ktos Inny"), None),
    (W, "player_a", None, res(set_score_a=1, set_score_b=0, score_raw="6-4"), None),
    (G, "over", 22.5, res(score_raw="7-6 4-6"), None),
    (G, "over", 22.5, res(score_raw="5-7 7-6 11-13"), None),
    ("TENNIS_MATCH_SET_SCORE", "2:1", None, res(), None),
    (W, "player_a", None, res(result_type="interrupted"), None),
]

with psycopg.connect(URL, autocommit=True) as c:
    c.execute(f"DROP DATABASE IF EXISTS {DB}")
    c.execute(f"CREATE DATABASE {DB}")
try:
    with psycopg.connect(URL, dbname=DB, autocommit=True) as c:
        c.execute(STUB)
        sql = (ROOT / "migrations/20261223_auto_settle_tips.sql").read_text()
        c.execute(sql)
        c.execute(sql)  # powtarzalna
        for market, sel, line, result, expected in CASES:
            row = c.execute("SELECT * FROM app_private.tip_outcome(%s,%s,%s::numeric,%s,'Ekaterina Alexandrova','Joanna Garland')",
                            (market, sel, line, json.dumps(result))).fetchone()
            assert row == expected, (market, sel, line, result, row, expected)

        a, b = (c.execute("INSERT INTO tennis_players(display_name) VALUES (%s) RETURNING id", (n,)).fetchone()[0]
                for n in ("Ekaterina Alexandrova", "Joanna Garland"))
        ev = c.execute("INSERT INTO tennis_events(player_a_id,player_b_id) VALUES (%s,%s) RETURNING id", (a, b)).fetchone()[0]
        tip = lambda status, m, s: c.execute("INSERT INTO published_tips(event_id,status,market_key,selection_key) VALUES (%s,%s,%s,%s) RETURNING id", (ev, status, m, s)).fetchone()[0]
        auto, manual, gone = tip("published", W, "player_a"), tip("settled", W, "player_a"), tip("withdrawn", W, "player_a")
        c.execute("INSERT INTO published_tip_settlements(tip_id,revision,result,source) VALUES (%s,1,'lost','admin')", (manual,))
        put = lambda r: c.execute("UPDATE tennis_events SET metadata=jsonb_build_object('result',%s::jsonb) WHERE id=%s", (json.dumps(r), ev))
        rows = lambda t: c.execute("SELECT revision,result FROM published_tip_settlements WHERE tip_id=%s ORDER BY revision", (t,)).fetchall()
        put(res())
        assert rows(auto) == [(1, "won")] and rows(manual) == [(1, "lost")] and rows(gone) == []
        assert c.execute("SELECT status FROM published_tips WHERE id=%s", (auto,)).fetchone() == ("settled",)
        put(res(fetched_at="x"))
        assert rows(auto) == [(1, "won")]  # ten sam wynik: bez nowej rewizji
        put(res(result_type="retirement"))
        assert rows(auto) == [(1, "won"), (2, "void")]  # korekta źródła: nowa rewizja
        # błąd rozliczenia nie blokuje zapisu wyniku
        c.execute("ALTER TABLE published_tip_audit RENAME TO x")
        put(res())
        assert c.execute("SELECT metadata->'result'->>'result_type' FROM tennis_events").fetchone() == ("regular",)
        c.execute((ROOT / "migrations/20261223_auto_settle_tips.rollback.sql").read_text())
finally:
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
print("auto settle: OK", len(CASES))
