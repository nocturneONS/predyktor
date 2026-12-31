"""Konta bazy niemieckich bukmacherów, ich połączenia i tokeny zapisu (zgoda właściciela 30.12.2026, 23:11).

python -m scripts.provision_germany database      migracje (raz), loginy, adres bazy jako sekret NEON_DATABASE_URL Workera
python -m scripts.provision_germany tokens [orchestrator]   nowy token zapisu na firmę: w jej Workerze, a z „orchestrator” także w orkiestratorze

GERMAN_BOOKS="sportingbet bet365" zawęża pracę do tych firm; pozostałych kont i tokenów wtedy nie rusza.
Hasła i tokeny powstają losowo w przebiegu i trafiają wyłącznie do Neon i sekretów Workerów (token GitHuba nie może tworzyć Hyperdrive, jak przy Francji 25.12.2026). Ponowne uruchomienie bezpiecznie je wymienia.
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

ALL_BOOKS = ("winamax", "betano", "betway", "sportingbet", "bet365", "williamhill", "polymarket", "fanatics", "placard", "solverde")
LAND = {"williamhill": "es", "polymarket": "us", "fanatics": "us", "placard": "pt", "solverde": "pt"}  # pozostałe: Niemcy
FORBIDDEN = "rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls"
MIGRATIONS = {"betway_de": "20261231_germany.sql", "bet365_de": "20261231_germany_2.sql", "williamhill_es": "20261231_spain.sql", "polymarket_us": "20261231_usa.sql", "solverde_pt": "20261231_portugal.sql", "fanatics_us": "20261231_fanatics.sql"}  # firma, po której poznajemy, że migracja już była


def chosen(text: str | None) -> tuple[str, ...]:
    books = tuple((text or "").split()) or ALL_BOOKS
    if len(set(books)) != len(books) or not set(books) <= set(ALL_BOOKS):
        raise SystemExit("Nieznana firma w GERMAN_BOOKS")
    return books


BOOKS = chosen(os.environ.get("GERMAN_BOOKS"))


def names(book: str) -> dict[str, str]:
    land = LAND.get(book, "de")
    group = f"predyktor_{book}_{land}_ingest"
    return {"group": group, "login": group + "_login_prod", "worker": f"predyktor-{book}-{land}-ingest-prod", "orchestrator_secret": f"{book.upper()}_{land.upper()}_SYNC_TOKEN"}


def login_url(owner_url: str, book: str, password: str) -> str:
    """Adres z pulą połączeń Neon i wymuszonym TLS, ale z kontem firmy zamiast właściciela."""
    url = urlsplit(owner_url)
    first, _, rest = (url.hostname or "").partition(".")
    host = (first if first.endswith("-pooler") else first + "-pooler") + "." + rest
    return f"postgresql://{names(book)['login']}:{password}@{host}/{url.path.lstrip('/')}?sslmode=require"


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
        for provider, file in MIGRATIONS.items():
            if conn.execute("SELECT 1 FROM public.bookmakers WHERE provider = %s", (provider,)).fetchone():
                print("Migracja była już zastosowana:", file)
                continue
            conn.execute("SET lock_timeout = '5s'")
            conn.execute((Path(__file__).resolve().parent.parent / "migrations" / file).read_text(encoding="utf-8"))
            print("Migracja zastosowana:", file)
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
    for book in BOOKS:
        address = login_url(owner, book, passwords[book])
        print("::add-mask::" + address)
        with psycopg.connect(address, connect_timeout=30, prepare_threshold=None) as conn:
            if conn.execute("SELECT current_user").fetchone()[0] != names(book)["login"]:
                raise SystemExit("Nowe konto nie działa; przerwano")
        cloudflare("PUT", f"/workers/scripts/{names(book)['worker']}/secrets", {"name": "NEON_DATABASE_URL", "text": address, "type": "secret_text"})
        print("Połączenie ustawione:", names(book)["worker"])


def tokens(orchestrator: bool) -> None:
    for book in BOOKS:
        n, token = names(book), masked(48)
        targets = [(n["worker"], "SYNC_TOKEN")] + ([("predyktor-odds-orchestrator", n["orchestrator_secret"])] if orchestrator else [])
        for script, secret in targets:
            cloudflare("PUT", f"/workers/scripts/{script}/secrets", {"name": secret, "text": token, "type": "secret_text"})
            print("Sekret ustawiony:", script, secret)
        if book == "bet365" and os.environ.get("MOVIODDS_API_KEY"):  # klucz jest dziś nieobowiązkowy
            cloudflare("PUT", f"/workers/scripts/{n['worker']}/secrets", {"name": "MOVIODDS_API_KEY", "text": os.environ["MOVIODDS_API_KEY"], "type": "secret_text"})
            print("Sekret ustawiony:", n["worker"], "MOVIODDS_API_KEY")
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
