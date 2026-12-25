"""Jednorazowo: konto bazy dla kursów francuskich, połączenie Hyperdrive i wspólny token zapisu (decyzja właściciela 25.12.2026).

Hasło i token powstają losowo w tym przebiegu i trafiają wyłącznie do Neon, Hyperdrive i sekretów Workerów. Nic nie jest wypisywane ani zapisywane w repozytorium.
Ponowne uruchomienie bezpiecznie wymienia hasło i token.
"""
from __future__ import annotations

import json
import os
import secrets
import urllib.error
import urllib.request
from urllib.parse import urlsplit

GROUP, LOGIN, NAME = "predyktor_france_ingest", "predyktor_france_ingest_login_prod", "predyktor-france-prod"
FORBIDDEN = "rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls"


def hyperdrive_body(owner_url: str, password: str) -> dict:
    """Połączenie bezpośrednie (bez „-pooler”): pulą zarządza Hyperdrive. Pamięć podręczna wyłączona, bo to zapis."""
    url = urlsplit(owner_url)
    return {"name": NAME, "origin": {"scheme": "postgres", "host": (url.hostname or "").replace("-pooler", ""), "port": url.port or 5432, "database": url.path.lstrip("/"), "user": LOGIN, "password": password}, "caching": {"disabled": True}}


def cloudflare(method: str, path: str, body: dict | None = None) -> dict:
    request = urllib.request.Request(f"https://api.cloudflare.com/client/v4/accounts/{os.environ['CLOUDFLARE_ACCOUNT_ID']}{path}", method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": "Bearer " + os.environ["CLOUDFLARE_API_TOKEN"], "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def main() -> None:
    import psycopg
    from psycopg import sql

    owner = os.environ["NEON_OWNER_DATABASE_URL"]
    password = secrets.token_urlsafe(40)
    print("::add-mask::" + password)
    with psycopg.connect(owner, connect_timeout=30) as conn:
        if not conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s AND NOT rolcanlogin", (GROUP,)).fetchone():
            raise SystemExit("Najpierw migracja 20261225_france_ingest.sql: brak roli grupowej")
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (LOGIN,)).fetchone()
        verb = sql.SQL("ALTER ROLE {} LOGIN INHERIT PASSWORD {}" if exists else "CREATE ROLE {} LOGIN INHERIT PASSWORD {}")
        conn.execute(verb.format(sql.Identifier(LOGIN), sql.Literal(password)))
        conn.execute(sql.SQL("GRANT {} TO {} WITH INHERIT TRUE, SET FALSE").format(sql.Identifier(GROUP), sql.Identifier(LOGIN)))
        if conn.execute(f"SELECT 1 FROM pg_roles WHERE rolname = %s AND ({FORBIDDEN})", (LOGIN,)).fetchone():
            raise SystemExit("Konto ma zbyt szerokie uprawnienia; przerwano")
        groups = [r[0] for r in conn.execute("SELECT r.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE m.rolname = %s", (LOGIN,))]
        if groups != [GROUP]:
            raise SystemExit("Konto należy do innych grup; przerwano")
    body = hyperdrive_body(owner, password)
    found = next((c for c in cloudflare("GET", "/hyperdrive/configs")["result"] if c["name"] == NAME), None)
    saved = cloudflare("PUT", f"/hyperdrive/configs/{found['id']}", body) if found else cloudflare("POST", "/hyperdrive/configs", body)
    token = secrets.token_urlsafe(48)
    print("::add-mask::" + token)
    for script, secret in (("predyktor-france-ingest-prod", "SYNC_TOKEN"), ("predyktor-odds-orchestrator", "FRANCE_SYNC_TOKEN")):
        try:
            cloudflare("PUT", f"/workers/scripts/{script}/secrets", {"name": secret, "text": token, "type": "secret_text"})
            print("Sekret ustawiony:", script, secret)
        except urllib.error.HTTPError as error:
            print("::error::Sekret nieustawiony:", script, error.code)
            raise SystemExit(1) from error
    print("Hyperdrive id:", saved["result"]["id"])


if __name__ == "__main__":
    main()
