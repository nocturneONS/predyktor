"""Konta bazy niemieckich bukmacherów, ich Hyperdrive i tokeny zapisu (zgoda właściciela 30.12.2026, 23:11).

python -m scripts.provision_germany database      migracja, trzy loginy, trzy Hyperdrive; identyfikatory (nie są tajne) w germany-ids.json
python -m scripts.provision_germany tokens [orchestrator]   nowy token zapisu na firmę: w jej Workerze, a z „orchestrator” także w orkiestratorze

Hasła i tokeny powstają losowo w przebiegu i trafiają wyłącznie do Neon, Hyperdrive i sekretów Workerów. Ponowne uruchomienie bezpiecznie je wymienia.
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

BOOKS = ("winamax", "betano", "betway")
FORBIDDEN = "rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls"
MIGRATION = Path(__file__).resolve().parent.parent / "migrations" / "20261231_germany.sql"


def names(book: str) -> dict[str, str]:
    group = f"predyktor_{book}_de_ingest"
    return {"group": group, "login": group + "_login_prod", "hyperdrive": f"predyktor-{book}-de-prod", "worker": f"predyktor-{book}-de-ingest-prod", "orchestrator_secret": f"{book.upper()}_DE_SYNC_TOKEN"}


def hyperdrive_body(owner_url: str, book: str, password: str) -> dict:
    """Połączenie bezpośrednie (bez „-pooler”): pulą zarządza Hyperdrive. Pamięć podręczna wyłączona, bo to zapis. Limit 5 jak u polskich firm."""
    url, n = urlsplit(owner_url), names(book)
    return {"name": n["hyperdrive"], "origin": {"scheme": "postgres", "host": (url.hostname or "").replace("-pooler", ""), "port": url.port or 5432, "database": url.path.lstrip("/"), "user": n["login"], "password": password}, "caching": {"disabled": True}, "origin_connection_limit": 5}


def cloudflare(method: str, path: str, body: dict | None = None) -> dict:
    request = urllib.request.Request(f"https://api.cloudflare.com/client/v4/accounts/{os.environ['CLOUDFLARE_ACCOUNT_ID']}{path}", method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": "Bearer " + os.environ["CLOUDFLARE_API_TOKEN"], "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def masked(size: int) -> str:
    value = secrets.token_urlsafe(size)
    print("::add-mask::" + value)
    return value


def database() -> None:
    import psycopg
    from psycopg import sql

    owner, passwords = os.environ["NEON_OWNER_DATABASE_URL"], {b: masked(40) for b in BOOKS}
    with psycopg.connect(owner, connect_timeout=30, autocommit=True) as conn:
        conn.execute("SET lock_timeout = '5s'")
        conn.execute(MIGRATION.read_text(encoding="utf-8"))
        print("Migracja zastosowana")
    with psycopg.connect(owner, connect_timeout=30) as conn:
        for book in BOOKS:
            n = names(book)
            if not conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s AND NOT rolcanlogin", (n["group"],)).fetchone():
                raise SystemExit("Brak roli grupowej " + n["group"])
            exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (n["login"],)).fetchone()
            verb = sql.SQL("ALTER ROLE {} LOGIN INHERIT PASSWORD {}" if exists else "CREATE ROLE {} LOGIN INHERIT PASSWORD {}")
            conn.execute(verb.format(sql.Identifier(n["login"]), sql.Literal(passwords[book])))
            conn.execute(sql.SQL("GRANT {} TO {} WITH INHERIT TRUE, SET FALSE").format(sql.Identifier(n["group"]), sql.Identifier(n["login"])))
            if conn.execute(f"SELECT 1 FROM pg_roles WHERE rolname = %s AND ({FORBIDDEN})", (n["login"],)).fetchone():
                raise SystemExit("Konto ma zbyt szerokie uprawnienia; przerwano")
            groups = [r[0] for r in conn.execute("SELECT r.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE m.rolname = %s", (n["login"],))]
            if groups != [n["group"]]:
                raise SystemExit("Konto należy do innych grup; przerwano")
    known, ids = {c["name"]: c["id"] for c in cloudflare("GET", "/hyperdrive/configs")["result"]}, {}
    for book in BOOKS:
        body, found = hyperdrive_body(owner, book, passwords[book]), known.get(names(book)["hyperdrive"])
        ids[book] = (cloudflare("PUT", f"/hyperdrive/configs/{found}", body) if found else cloudflare("POST", "/hyperdrive/configs", body))["result"]["id"]
    Path("germany-ids.json").write_text(json.dumps(ids), encoding="utf-8")
    print("Hyperdrive:", ids)


def tokens(orchestrator: bool) -> None:
    for book in BOOKS:
        n, token = names(book), masked(48)
        targets = [(n["worker"], "SYNC_TOKEN")] + ([("predyktor-odds-orchestrator", n["orchestrator_secret"])] if orchestrator else [])
        for script, secret in targets:
            cloudflare("PUT", f"/workers/scripts/{script}/secrets", {"name": secret, "text": token, "type": "secret_text"})
            print("Sekret ustawiony:", script, secret)
        if not orchestrator:  # tylko na czas próby w tym samym przebiegu
            with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as env:
                env.write(f"TOKEN_{book}={token}\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["database"]:
        database()
    elif sys.argv[1:2] == ["tokens"]:
        tokens(sys.argv[2:] == ["orchestrator"])
    else:
        raise SystemExit(__doc__)
