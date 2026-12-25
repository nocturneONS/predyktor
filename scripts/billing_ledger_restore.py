"""Odtwarza księgę płatności z kopii R2 do PUSTEJ bazy z wgranymi migracjami billing.

  TARGET_DATABASE_URL=... python scripts/billing_ledger_restore.py kopia.json.gz

Wszystko dzieje się w jednej transakcji. Baza, w której są już zamówienia, zostaje nietknięta.
Skrypt nie odtwarza Premium (app_private.entitlement_grants): okresy są w zdarzeniach typu 'paid'.
"""
import gzip
import json
import os
import sys

import psycopg

ORDER = ["plans", "assets", "statements", "orders", "transfers", "events", "consents", "confirmations"]


def restore(conn, raw: bytes) -> dict:
    text = (gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw).decode()
    data = json.loads(text)
    if data.get("format") != 1 or not set(ORDER) - {"confirmations"} <= set(data["tables"]) <= set(ORDER):
        raise SystemExit("Nieznany format kopii")
    with conn.transaction():
        if conn.execute("SELECT EXISTS (SELECT 1 FROM billing.orders)").fetchone()[0]:
            raise SystemExit("W tej bazie są już zamówienia. Odtwarzanie tylko do pustej księgi.")
        for t in ORDER:
            conn.execute(f"ALTER TABLE billing.{t} DISABLE TRIGGER USER")
        for t in ("statements", "assets", "plans"):  # wiersze startowe z migracji zastępuje kopia
            conn.execute(f"DELETE FROM billing.{t}")
        for t in ORDER:  # tekst JSON idzie do bazy bez przeliczania liczb w Pythonie
            conn.execute(f"INSERT INTO billing.{t} OVERRIDING SYSTEM VALUE SELECT r.* FROM jsonb_populate_recordset(NULL::billing.{t}, %s::jsonb -> 'tables' -> '{t}') r", (text,))
        for t in ("transfers", "events", "consents"):
            conn.execute(f"SELECT setval(pg_get_serial_sequence('billing.{t}', 'id'), COALESCE(max(id), 1), max(id) IS NOT NULL) FROM billing.{t}")
        seq = data["address_index"]
        conn.execute("SELECT setval('billing.address_index_seq', %s, %s)", (seq["last_value"], seq["is_called"]))
        for t in ORDER:
            conn.execute(f"ALTER TABLE billing.{t} ENABLE TRIGGER USER")
        same = conn.execute("SELECT (x -> 'tables') @> (y -> 'tables') AND (y -> 'tables') || jsonb_build_object('confirmations', COALESCE(y -> 'tables' -> 'confirmations', '[]')) = (x -> 'tables') AND x -> 'address_index' = y -> 'address_index' FROM (SELECT billing.export_ledger()::jsonb AS x, %s::jsonb AS y) q", (text,)).fetchone()[0]
        if not same:
            raise SystemExit("Odtworzona księga różni się od kopii. Nic nie zapisano.")
    return {t: len(data["tables"].get(t, [])) for t in ORDER}


if __name__ == "__main__":
    with open(sys.argv[1], "rb") as f, psycopg.connect(os.environ["TARGET_DATABASE_URL"], autocommit=True) as c:
        print(restore(c, f.read()))
