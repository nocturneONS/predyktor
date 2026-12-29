"""Płatności: prawdziwe migracje (granty, polecenia, billing) na minimalnych tabelach, w osobnej bazie."""
import gzip
import os
import sys
import threading
import unittest
from pathlib import Path

if __name__ != "__main__":  # `unittest discover` w pipeline: test wymaga osobnej bazy
    raise unittest.SkipTest("run directly with TEST_DATABASE_URL")

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from billing_ledger_restore import ORDER, restore

URL = os.environ["TEST_DATABASE_URL"]
DB = "billing_core_test"
ROOT = Path(__file__).resolve().parents[1]
STUB = """
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='predyktor_user_api') THEN CREATE ROLE predyktor_user_api NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='predyktor_admin_api') THEN CREATE ROLE predyktor_admin_api NOLOGIN; END IF;
END $$;
CREATE SCHEMA app_private;
CREATE TABLE app_private.user_profiles (auth_user_id uuid PRIMARY KEY, role text NOT NULL, display_name text); ALTER TABLE app_private.user_profiles ADD COLUMN email text DEFAULT 'klient@example.com';
CREATE TABLE tennis_players (id uuid PRIMARY KEY, display_name text);
CREATE TABLE tennis_events (id uuid PRIMARY KEY, player_a_id uuid, player_b_id uuid, scheduled_at timestamptz, tournament_name text, competition_label text, surface text);
"""
PRE = [ROOT / "db/migrations/20261215_published_tips_foundation.sql",
       ROOT / "migrations/20261218_published_tips_immutability_and_entitlements.sql",
       ROOT / "migrations/20261218_owltips_phase1_history_contract_grants.sql",
       ROOT / "migrations/20261222_referrals.sql",
       ROOT / "migrations/20261225_referral_reward_concurrency.sql"]
SQL = (ROOT / "migrations/20261225_billing_core.sql").read_text()
CONSENTS = (ROOT / "migrations/20261225_billing_consents.sql").read_text()
CONSENTS_BACK = (ROOT / "migrations/20261225_billing_consents.rollback.sql").read_text()
V = "2026-12-25"
BACKUPS = (ROOT / "migrations/20261225_billing_backups.sql").read_text()
BACKUPS_BACK = (ROOT / "migrations/20261225_billing_backups.rollback.sql").read_text()
CONFIRM = (ROOT / "migrations/20261225_billing_confirmations.sql").read_text()
CONFIRM_BACK = (ROOT / "migrations/20261225_billing_confirmations.rollback.sql").read_text()
LOGINS = (ROOT / "migrations/20261225_billing_production_logins.sql").read_text()
PRICES = (ROOT / "migrations/20261226_billing_prices.sql").read_text()
PRICES_BACK = (ROOT / "migrations/20261226_billing_prices.rollback.sql").read_text()
BACK = (ROOT / "migrations/20261225_billing_core.rollback.sql").read_text()
SENDER = "0x" + "9" * 40
n_tx = 0


def fails(c, sql, args=(), text=None):
    try:
        c.execute(sql, args)
    except psycopg.Error as e:
        assert text is None or text in str(e), (text, str(e))
        return
    raise AssertionError(f"should fail: {sql} {args}")


with psycopg.connect(URL, autocommit=True) as c:
    c.execute(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
    c.execute(f"CREATE DATABASE {DB}")
try:
    with psycopg.connect(URL, dbname=DB, autocommit=True) as c:
        one = lambda q, a=(): c.execute(q, a).fetchone()
        c.execute(STUB)
        for p in PRE:
            c.execute(p.read_text())
        c.execute(SQL)
        c.execute(SQL)  # powtarzalna
        c.execute(CONSENTS)
        c.execute(CONSENTS)
        c.execute(BACKUPS)
        c.execute(BACKUPS)
        c.execute(CONFIRM)
        c.execute(CONFIRM)
        c.execute(LOGINS)
        c.execute(LOGINS)

        users = 0
        def user():
            global users
            users += 1
            u = f"00000000-0000-4000-8000-{users:012d}"
            c.execute("INSERT INTO app_private.user_profiles VALUES (%s,'user','U')", (u,))
            return u

        def order(u, plan="month", asset="usdc-polygon", conn=c):
            existing, idx = conn.execute("SELECT * FROM billing.prepare_order(%s,%s,%s)", (u, plan, asset)).fetchone()
            if existing:
                return existing
            return conn.execute("SELECT billing.create_order(%s,%s,%s,%s,%s,%s,%s,%s)", (u, plan, asset, idx, f"0x{idx + 1:040X}", V, V, "de")).fetchone()[0]

        CONTRACT = {r[0]: (r[1], r[2]) for r in c.execute("SELECT id, chain_id, contract FROM billing.assets")}

        def pay(o, units, asset=None, confirmed=True, tx=None, log=0, at="now()", contract=None, settle=True):
            global n_tx
            if tx is None:
                n_tx += 1
                tx = f"0x{n_tx:064x}"
            addr, own = one("SELECT address, asset_id FROM billing.orders WHERE id=%s", (o,))
            chain, token = CONTRACT[asset or own]
            r = one(f"SELECT billing.record_transfer(%s,%s,%s,%s,%s,%s,%s,1,{at},%s)", (chain, tx, log, contract or token, SENDER, addr, units, confirmed))[0]
            return tx, (one("SELECT billing.settle_order(%s)", (o,))[0] if settle else r)

        row = lambda o: one("SELECT status, review_reason, received_units::bigint, late FROM billing.orders WHERE id=%s", (o,))
        grants = lambda u: one("SELECT count(*) FROM app_private.entitlement_grants WHERE auth_user_id=%s AND source='order'", (u,))[0]
        days = lambda u: one("SELECT plan, round(extract(epoch FROM valid_until-now())/86400)::int FROM app_private.user_entitlements WHERE auth_user_id=%s", (u,))
        age = lambda o: c.execute("ALTER TABLE billing.orders DISABLE TRIGGER guard_rows; UPDATE billing.orders SET expires_at=now()-interval '1 hour', created_at=now()-interval '2 hours' WHERE id='%s'; ALTER TABLE billing.orders ENABLE TRIGGER guard_rows" % o)

        # pary startowo wyłączone; dokładnie pięć uzgodnionych
        assert c.execute("SELECT id FROM billing.assets ORDER BY id").fetchall() == [("usdc-arbitrum",), ("usdc-base",), ("usdc-polygon",), ("usdt-arbitrum",), ("usdt-polygon",)]
        u = user()
        fails(c, "SELECT * FROM billing.prepare_order(%s,'month','usdc-polygon')", (u,), "asset_unavailable")
        c.execute("UPDATE billing.assets SET enabled=true")
        assert c.execute("SELECT code, price_cents, period_days FROM billing.plans ORDER BY price_cents").fetchall() == [("month", 1999, 30), ("year", 11999, 365), ("lifetime", 19900, None)]

        # czterech klientów naraz: każdy ma swój adres, wynik zależy tylko od adresu
        a, b, cc, d = user(), user(), user(), user()
        oa, ob, oc, od = order(a), order(b), order(cc, "year", "usdt-arbitrum"), order(d)
        assert len({one("SELECT address FROM billing.orders WHERE id=%s", (x,))[0] for x in (oa, ob, oc, od)}) == 4
        assert pay(oa, 19_990_000)[1] == "paid" and pay(oc, 119_990_000)[1] == "paid" and pay(od, 10_000_000)[1] == "partially_paid"
        assert days(a) == ("premium", 30) and days(cc) == ("premium", 365) and days(b) is None and days(d) is None
        assert row(ob)[0] == "pending"
        assert pay(od, 9_990_000)[1] == "paid" and days(d) == ("premium", 30)  # dopłata na ten sam adres

        # idempotencja: ten sam transfer i rozliczenie wiele razy = jeden grant
        o = order(u); tx, _ = pay(o, 19_990_000)
        for _ in range(3):
            assert pay(o, 19_990_000, tx=tx)[1] == "paid"
        assert grants(u) == 1 and row(o) == ("paid", None, 19_990_000, False)
        fails(c, "SELECT billing.record_transfer(137,%s,0,%s,%s,(SELECT address FROM billing.orders WHERE id=%s),5,1,now(),true)", (tx, CONTRACT["usdc-polygon"][1], SENDER, o), "mismatch")

        # przedłużenie od końca obecnego okresu; potem dożywotni i blokada dalszych zakupów
        o2 = order(u, "year"); pay(o2, 119_990_000)
        assert days(u) == ("premium", 395)
        o3, o4 = order(u, "lifetime"), order(u, "month", "usdt-polygon")
        pay(o3, 199_000_000)
        assert days(u) == ("premium", None)
        fails(c, "SELECT * FROM billing.prepare_order(%s,'month','usdc-base')", (u,), "already_lifetime")
        assert pay(o4, 19_990_000)[1] == "manual_review" and row(o4)[1] == "already_lifetime" and grants(u) == 3

        # niepotwierdzona wpłata nie daje Premium; reorganizacja przed i po
        v = user(); o = order(v); tx, s = pay(o, 19_990_000, confirmed=False)
        assert s == "confirming" and days(v) is None
        assert one("SELECT billing.mark_reorged(137,%s,0)", (tx,))[0] == o and one("SELECT billing.settle_order(%s)", (o,))[0] == "pending"
        assert pay(o, 19_990_000, tx=tx)[1] == "paid"
        assert pay(o, 19_990_000, tx=tx, confirmed=False)[1] == "paid" and row(o)[2] == 19_990_000  # spóźnione „wykryto”
        c.execute("SELECT billing.mark_reorged(137,%s,0)", (tx,)); c.execute("SELECT billing.settle_order(%s)", (o,))
        assert row(o)[:2] == ("paid", "reorg_after_paid") and days(v) == ("premium", 30)

        # tolerancja 1%, nadpłata, kilka transferów w jednej transakcji
        for units, want in ((19_790_100, ("paid", None)), (19_790_099, ("partially_paid", None)), (20_000_000, ("paid", None)), (20_989_999, ("paid", None)), (20_990_000, ("paid", "overpaid")), (25_000_000, ("paid", "overpaid"))):
            o = order(user()); pay(o, units); assert row(o)[:2] == want, (units, row(o))
        o = order(user()); tx, _ = pay(o, 10_000_000); assert pay(o, 9_990_000, tx=tx, log=1)[1] == "paid"

        # zła sieć lub token, spam, transfer zerowy, cudzy adres
        w = user(); o = order(w)
        assert pay(o, 19_990_000, asset="usdc-arbitrum")[1] == "manual_review" and row(o)[1] == "wrong_asset" and days(w) is None
        o = order(user())
        assert pay(o, 19_990_000, contract="0x" + "e" * 40, settle=False)[1] is None and pay(o, 0, settle=False)[1] is None
        assert row(o)[0] == "pending"
        assert one("SELECT billing.record_transfer(137,%s,0,%s,%s,%s,5,1,now(),true)", ("0x" + "f" * 64, CONTRACT["usdc-polygon"][1], SENDER, SENDER))[0] is None

        # termin: brak wpłaty = expired, pełna spóźniona = paid + late, niepełna = underpaid; settle_due nie kręci się w kółko
        x, y, z = user(), user(), user(); ox, oy, oz = order(x), order(y), order(z)
        pay(oz, 5_000_000)
        for q in (ox, oy, oz): age(q)
        assert one("SELECT billing.settle_due()")[0] == 3 and one("SELECT billing.settle_due()")[0] == 0
        assert row(ox)[0] == "expired" and row(oz)[:2] == ("partially_paid", "underpaid")
        assert pay(oy, 19_990_000)[1] == "paid" and row(oy)[3] is True and days(y) == ("premium", 30)
        # urwane rozliczenie: transfer zapisany, settle_order nie wywołany
        pay(ox, 19_990_000, settle=False); assert one("SELECT billing.settle_due()")[0] == 1 and row(ox)[0] == "paid"

        # to samo zamówienie wraca przy powtórnym kliknięciu; limity
        q = user(); o = order(q); assert order(q) == o
        order(q, "year"); order(q, "lifetime")
        fails(c, "SELECT * FROM billing.prepare_order(%s,'month','usdc-base')", (q,), "too_many_orders")
        fails(c, "SELECT billing.create_order(%s,'month','usdc-base',999999,%s)", (user(), "0x" + "a" * 40), "address_index_not_reserved")
        k = user(); idx = one("SELECT address_index FROM billing.prepare_order(%s,'month','usdc-base')", (k,))[0]
        fails(c, "SELECT billing.create_order(%s,'month','usdc-base',%s,(SELECT address FROM billing.orders LIMIT 1))", (k, idx), "orders_address_key")

        # polecenie: polecający dostaje miesiąc dokładnie raz
        ref, new = user(), user()
        c.execute("INSERT INTO app_private.referrals (referred_id, referrer_id, code) VALUES (%s,%s,'x')", (new, ref))
        o = order(new); pay(o, 19_990_000); pay(order(new, "year"), 119_990_000)
        assert one("SELECT count(*) FROM app_private.entitlement_grants WHERE auth_user_id=%s", (ref,))[0] == 1 and days(ref)[0] == "premium"
        assert one("SELECT count(*) FROM billing.events WHERE type='referral_reward_failed'")[0] == 0

        # usunięte konto: księga zostaje, wpłata idzie do sprawdzenia
        g = user(); o = order(g); c.execute("DELETE FROM app_private.user_profiles WHERE auth_user_id=%s", (g,))
        assert pay(o, 19_990_000)[1] == "manual_review" and row(o)[1] == "account_deleted"

        # użytkownik widzi tylko swoje
        assert one("SELECT count(*) FROM billing.user_orders(%s,%s)", (b, oa))[0] == 0 and one("SELECT count(*) FROM billing.user_orders(%s)", (a,))[0] == 1

        # zgody: bez obowiązującej wersji nie ma zamówienia, a zapis jest trwały
        z = user(); idx = one("SELECT address_index FROM billing.prepare_order(%s,'month','usdc-base')", (z,))[0]
        for consent, terms, lang in ((None, V, "pl"), ("2020-01-01", V, "pl"), (V, "2020-01-01", "pl"), (V, V, "xx")):
            fails(c, "SELECT billing.create_order(%s,'month','usdc-base',%s,%s,%s,%s,%s)", (z, idx, "0x" + "c" * 40, consent, terms, lang), "statement_outdated")
        assert one("SELECT count(*) FROM billing.orders WHERE auth_user_id=%s", (z,))[0] == 0
        assert c.execute("SELECT kind, version, lang, accepted_at IS NOT NULL, auth_user_id::text FROM billing.consents WHERE order_id=%s ORDER BY kind", (oa,)).fetchall() == [("immediate_delivery", V, "de", True, a), ("terms", V, "de", True, a)]
        c.execute("SELECT billing.accept_statements(%s,%s,%s,%s,'de')", (a, oa, V, V)); assert one("SELECT count(*) FROM billing.consents WHERE order_id=%s", (oa,))[0] == 2
        fails(c, "SELECT billing.accept_statements(%s,%s,%s,%s,'de')", (b, oa, V, V), "order_not_found")
        fails(c, "UPDATE billing.consents SET accepted_at=now()", (), "append-only"); fails(c, "DELETE FROM billing.consents", (), "append-only")
        fails(c, "UPDATE billing.statements SET body=body||'x'", (), "frozen"); fails(c, "DELETE FROM billing.statements", (), "append-only")
        assert one("SELECT count(*) FROM billing.statements WHERE kind='immediate_delivery' AND active AND body ~ '14'")[0] == 8
        assert one("SELECT count(*), count(DISTINCT body), bool_and(body ~ '§8' AND body ~ 'USDT' AND body ~ 'support@owltips.app' AND body !~ '\\[') FROM billing.statements WHERE kind='terms' AND active") == (8, 8, True)

        # ręczne sprawdzanie
        adm = user(); c.execute("UPDATE app_private.user_profiles SET role='admin' WHERE auth_user_id=%s", (adm,))
        res = lambda o, act, who=adm, note="ok": one("SELECT billing.admin_resolve(%s,%s,%s,%s)", (o, act, note, who))[0]
        bad = lambda text, *k, **kw: fails(c, "SELECT billing.admin_resolve(%s,%s,%s,%s)", (k[0], k[1], kw.get("note", "ok"), kw.get("who", adm)), text)
        m = user(); o = order(m); bad("no_confirmed_payment", o, "grant"); pay(o, 19_990_000, asset="usdc-arbitrum")
        bad("note_required", o, "grant", note=" "); bad("admin_required", o, "grant", who=m); bad("action_invalid", o, "x")
        assert res(o, "grant") == "paid" and days(m) == ("premium", 30) and grants(m) == 1; bad("already_paid", o, "grant")
        assert one("SELECT billing.settle_order(%s)", (o,))[0] == "paid" and grants(m) == 1 and one("SELECT reviewed_by::text FROM billing.orders WHERE id=%s", (o,))[0] == adm
        o = order(user()); pay(o, 25_000_000); assert res(o, "close") == "paid"
        assert one("SELECT reviewed_at IS NOT NULL FROM billing.orders WHERE id=%s", (o,))[0]
        pay(o, 5, asset="usdc-arbitrum"); assert one("SELECT review_reason, reviewed_at FROM billing.orders WHERE id=%s", (o,)) == ("wrong_asset", None)  # nowy powód otwiera sprawę

        # księgi nie da się zmienić ani skasować
        fails(c, "DELETE FROM billing.orders WHERE id=%s", (oa,), "append-only")
        fails(c, "UPDATE billing.events SET type='x'", (), "append-only")
        fails(c, "TRUNCATE billing.events", (), "append-only")
        fails(c, "UPDATE billing.orders SET address=%s WHERE id=%s", ("0x" + "b" * 40, ob), "frozen")
        fails(c, "UPDATE billing.transfers SET amount_units=1", (), "frozen")

        # równoległość: 8 naraz na jednym zamówieniu i dwa zamówienia jednej osoby
        r1, r2 = user(), user(); o1 = order(r1); pay(o1, 19_990_000, settle=False)
        p1, p2 = order(r2), order(r2, "year"); pay(p1, 19_990_000, settle=False); pay(p2, 119_990_000, settle=False)
        errors = []
        def run(oid):
            try:
                with psycopg.connect(URL, dbname=DB, autocommit=True) as k: k.execute("SELECT billing.settle_order(%s)", (oid,))
            except Exception as e: errors.append(e)
        ts = [threading.Thread(target=run, args=(i,)) for i in [o1] * 8 + [p1, p2] * 4]
        [t.start() for t in ts]; [t.join() for t in ts]
        assert not errors and grants(r1) == 1 and grants(r2) == 2 and days(r2) == ("premium", 395), (errors, days(r2))

        # to samo bez losowości: rozliczenie zaczęte wcześniej kończy się po drugim (czekało na blokadę)
        def late(first, second):
            with psycopg.connect(URL, dbname=DB) as k:
                k.execute("SELECT now()")
                c.execute("SELECT billing.settle_order(%s)", (second,))
                k.execute("SELECT billing.settle_order(%s)", (first,))
        w = user(); p1, p2 = order(w), order(w, "year"); pay(p1, 19_990_000, settle=False); pay(p2, 119_990_000, settle=False)
        late(p1, p2); assert grants(w) == 2 and days(w) == ("premium", 395), days(w)
        w = user(); p1, p2 = order(w), order(w, "lifetime"); pay(p1, 19_990_000, settle=False); pay(p2, 199_000_000, settle=False)
        late(p1, p2); assert row(p1)[:2] == ("manual_review", "already_lifetime") and days(w) == ("premium", None)
        ref, n1, n2 = user(), user(), user()
        for x in (n1, n2): c.execute("INSERT INTO app_private.referrals (referred_id, referrer_id, code) VALUES (%s,%s,'y')", (x, ref))
        p1, p2 = order(n1), order(n2); pay(p1, 19_990_000, settle=False); pay(p2, 19_990_000, settle=False)
        late(p1, p2); assert days(ref)[1] >= 59, days(ref)
        w, adm2 = user(), user(); c.execute("UPDATE app_private.user_profiles SET role='admin' WHERE auth_user_id=%s", (adm2,))
        p1, p2 = order(w), order(w, "year"); pay(p1, 19_990_000, asset="usdc-arbitrum", settle=False); pay(p2, 119_990_000, settle=False)
        with psycopg.connect(URL, dbname=DB) as k:
            k.execute("SELECT now()"); c.execute("SELECT billing.settle_order(%s)", (p2,)); k.execute("SELECT billing.admin_resolve(%s,'grant','ok',%s)", (p1, adm2))
        assert days(w) == ("premium", 395), days(w)

        # role: nikt nie ma więcej, niż potrzebuje
        def as_role(role, sql, ok):
            c.execute(f"SET ROLE {role}")
            try:
                c.execute(sql); got = True
            except psycopg.errors.InsufficientPrivilege: got = False
            except psycopg.Error: got = True  # wpuszczony, zatrzymały go dane
            finally: c.execute("RESET ROLE")
            assert got == ok, (role, sql, got)
        rec = "SELECT billing.record_transfer(1,'x',0,'x','x','x',1,1,now(),true)"
        settle = f"SELECT billing.settle_order('{oa}')"
        for role, sql, ok in [
            ("predyktor_user_api", "SELECT * FROM billing.plans", True), ("predyktor_user_api", f"SELECT * FROM billing.user_orders('{a}')", True),
            ("predyktor_user_api", rec, False), ("predyktor_user_api", settle, False), ("predyktor_user_api", "SELECT * FROM billing.orders", False),
            ("predyktor_user_api", "UPDATE billing.plans SET price_cents=1", False),
            ("predyktor_billing_monitor", rec, True), ("predyktor_billing_monitor", settle, False), ("predyktor_billing_monitor", "SELECT * FROM app_private.entitlement_grants", False),
            ("predyktor_billing_settler", settle, True), ("predyktor_billing_settler", rec, False), ("predyktor_billing_settler", "SELECT billing.export_ledger()", True),
            ("predyktor_billing_monitor", "SELECT billing.export_ledger()", False), ("predyktor_user_api", "SELECT billing.export_ledger()", False), ("predyktor_admin_api", "SELECT billing.export_ledger()", False), ("predyktor_admin_api", "SELECT max(created_at) FROM billing.backups", True), ("predyktor_user_api", "SELECT * FROM billing.backups", False),
            ("predyktor_admin_api", "SELECT * FROM billing.orders", True), ("predyktor_admin_api", settle, False), ("predyktor_admin_api", "UPDATE billing.assets SET enabled=true", False),
            ("predyktor_user_api", f"SELECT billing.create_order('{a}','month','usdc-base',0,'0x{"d" * 40}')", False), ("predyktor_user_api", f"SELECT billing.create_order('{a}','month','usdc-base',0,'0x{"d" * 40}','x','x','pl')", True),
            ("predyktor_user_api", f"SELECT billing.admin_resolve('{oa}','close','x','{a}')", False), ("predyktor_admin_api", f"SELECT billing.admin_resolve('{oa}','close','x','{a}')", True), ("predyktor_user_api", "SELECT * FROM billing.consents", False),
        ]: as_role(role, sql, ok)

        # potwierdzenie zakupu: raz, tylko po pełnej potwierdzonej wpłacie, przed Premium; po awarii ponawiane
        claim = lambda o: c.execute("SELECT * FROM billing.claim_confirmation(%s)", (o,)).fetchall()
        due = lambda: {r[0] for r in c.execute("SELECT * FROM billing.confirmations_due()")}
        w = user(); o1 = order(w); assert claim(o1) == [] and o1 not in due()
        pay(o1, 10_000_000, settle=False); assert claim(o1) == []
        pay(o1, 9_990_000, settle=False, confirmed=False); assert claim(o1) == []
        pay(o1, 9_990_000, settle=False); assert o1 in due()
        got = claim(o1); assert len(got) == 1 and grants(w) == 0
        assert got[0][:8] == ("klient@example.com", "de", "month", 30, "19990000", 6, "USDC", "polygon"), got[0][:8]
        assert got[0][9] and "14" in got[0][10] and got[0][11] == V and "§8" in got[0][12] and len(got[0][13]) == 2
        assert claim(o1) == []  # drugi wysyłający w tym samym czasie nie dostaje nic
        c.execute("SELECT billing.record_confirmation(%s,NULL,'E_DELIVERY_FAILED')", (o1,)); assert o1 in due() and len(claim(o1)) == 1
        c.execute("SELECT billing.record_confirmation(%s,'<a@owltips.app>',NULL)", (o1,)); assert claim(o1) == [] and o1 not in due()
        c.execute("SELECT billing.record_confirmation(%s,NULL,'spoznione')", (o1,)); assert one("SELECT sent_at IS NOT NULL, last_error, attempts FROM billing.confirmations WHERE order_id=%s", (o1,)) == (True, None, 2)
        assert [r[0] for r in c.execute("SELECT type FROM billing.events WHERE order_id=%s AND type LIKE 'confirmation%%' ORDER BY id", (o1,))] == ["confirmation_failed", "confirmation_sent"]
        fails(c, "SELECT billing.record_confirmation(%s,NULL,NULL)", (o1,), "confirmation_result_invalid")
        c.execute("SELECT billing.settle_order(%s)", (o1,)); assert grants(w) == 1 and claim(o1) == []
        w = user(); p1, p2 = order(w, "lifetime"), order(w); pay(p1, 199_000_000); pay(p2, 19_990_000, settle=False)
        assert claim(p2) == [] and p2 not in due() and p1 in due()  # dożywotni już jest: drugi zakup nie włączy Premium, więc nie potwierdzamy
        c.execute("INSERT INTO billing.confirmations (order_id, attempts, last_error) VALUES (%s,12,'x')", (p1,)); assert claim(p1) == [] and p1 not in due()
        for sql in ("SELECT * FROM billing.claim_confirmation(NULL)", "SELECT * FROM billing.confirmations_due()"):
            as_role("predyktor_billing_settler", sql, True); as_role("predyktor_billing_monitor", sql, False); as_role("predyktor_user_api", sql, False); as_role("predyktor_admin_api", sql, False)
        as_role("predyktor_admin_api", "SELECT * FROM billing.confirmations", True); as_role("predyktor_user_api", "SELECT * FROM billing.confirmations", False)
        assert {(m, r) for m, r in c.execute("SELECT m.rolname, g.rolname FROM pg_auth_members x JOIN pg_roles m ON m.oid=x.member JOIN pg_roles g ON g.oid=x.roleid WHERE m.rolname LIKE 'predyktor_billing_%%_prod' AND x.inherit_option")} == {(f"predyktor_billing_{x}_login_prod", f"predyktor_billing_{x}") for x in ("monitor", "settler")}

        # zmiana cen: stare zamówienie zachowuje kwotę i nie jest podsuwane przy nowym zakupie
        w = user(); old = order(w); c.execute(PRICES); c.execute(PRICES)
        assert c.execute("SELECT code, price_cents FROM billing.plans ORDER BY price_cents").fetchall() == [("month", 2000), ("year", 10000), ("lifetime", 25000)]
        new = order(w); units = lambda o: one("SELECT amount_units, min_units FROM billing.orders WHERE id=%s", (o,))
        assert new != old and units(old)[0] == 19_990_000 and units(new) == (20_000_000, 19_800_000)
        pay(old, 19_990_000); assert days(w) == ("premium", 30), days(w)
        c.execute(PRICES_BACK); assert one("SELECT sum(price_cents) FROM billing.plans")[0] == 1999 + 11999 + 19900; c.execute(PRICES)

        # kopia księgi: obejmuje każdą tabelę i odtwarza się co do wiersza w pustej bazie
        assert {r[0] for r in c.execute("SELECT tablename FROM pg_tables WHERE schemaname='billing'")} == set(ORDER) | {"backups"}
        ledger = one("SELECT billing.export_ledger()")[0]
        assert "@" not in ledger.replace("@owltips.app", "")  # jedyny adres to kontakt z regulaminu
        fails(c, "SELECT billing.record_backup('k','zle',1)"); c.execute("SELECT billing.record_backup('k',%s,1)", ("a" * 64,)); fails(c, "SELECT billing.record_backup('k',%s,1)", ("a" * 64,), "backups_object_key_key")
        try: restore(c, ledger.encode()); raise AssertionError("odtworzono do pełnej bazy")
        except SystemExit as e: assert "są już zamówienia" in str(e)
        c.execute(f"DROP DATABASE IF EXISTS {DB}_restore WITH (FORCE)"); c.execute(f"CREATE DATABASE {DB}_restore")
        with psycopg.connect(URL, dbname=DB + "_restore", autocommit=True) as k:
            k.execute(STUB)
            for p in PRE: k.execute(p.read_text())
            k.execute(SQL); k.execute(CONSENTS); k.execute(BACKUPS); k.execute(CONFIRM)
            k.execute("SET timezone TO 'Asia/Tokyo'")  # inna strefa niż w bazie, z której jest kopia
            counts = restore(k, gzip.compress(ledger.encode()))
            assert counts["orders"] > 20 and counts["transfers"] > 20 and counts["consents"] > 20, counts
            k.execute("SET timezone TO 'UTC'"); c.execute("SET timezone TO 'UTC'")
            for t in ORDER:
                q = f"SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM billing.{t} t"
                assert k.execute(q).fetchone() == one(q), t
            # następne zamówienie nie dostanie zajętego adresu, a księga znów jest zamknięta
            k.execute("INSERT INTO app_private.user_profiles VALUES (%s,'user','U')", (a,))
            top = one("SELECT max(address_index) FROM billing.orders")[0]
            assert k.execute("SELECT nextval('billing.address_index_seq')").fetchone()[0] > top
            fails(k, "DELETE FROM billing.orders", (), "append-only"); fails(k, "UPDATE billing.events SET type='x'", (), "append-only")
        c.execute(f"DROP DATABASE {DB}_restore WITH (FORCE)")

        fails(c, BACK, (), "not empty"); c.execute("ROLLBACK")
        assert one("SELECT count(*) FROM billing.orders")[0] > 20
finally:
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")

# rollback pustego schematu
with psycopg.connect(URL, autocommit=True) as c:
    c.execute(f"CREATE DATABASE {DB}")
try:
    with psycopg.connect(URL, dbname=DB, autocommit=True) as c:
        c.execute(STUB)
        for p in PRE: c.execute(p.read_text())
        c.execute(SQL); c.execute(CONSENTS); c.execute(BACKUPS); c.execute(CONFIRM); c.execute(CONFIRM_BACK); c.execute(BACKUPS_BACK); c.execute(CONSENTS_BACK); c.execute(BACK)
        assert c.execute("SELECT to_regnamespace('billing')").fetchone()[0] is None
finally:
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
print("billing core: OK")
