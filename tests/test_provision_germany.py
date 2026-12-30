from pathlib import Path

from scripts.provision_germany import BOOKS, login_url, names


def test_pooled_tls_connection_with_own_login():
    for book in BOOKS:
        assert login_url("postgresql://owner:x@ep-a.eu.neon.tech/neondb?sslmode=require", book, "p") == f"postgresql://predyktor_{book}_de_ingest_login_prod:p@ep-a-pooler.eu.neon.tech/neondb?sslmode=require"


def test_every_book_has_a_worker_and_a_role():
    root = Path(__file__).resolve().parent.parent
    migration = (root / "migrations/20261231_germany.sql").read_text(encoding="utf-8")
    for book in BOOKS:
        toml = (root / f"wrangler.{book}-de.production.toml").read_text(encoding="utf-8")
        assert f'name = "{names(book)["worker"]}"' in toml and names(book)["group"] in toml and f"'{book}_de'" in migration
