from pathlib import Path

import pytest

from scripts.provision_germany import ALL_BOOKS as BOOKS, LAND, MIGRATIONS, chosen, login_url, names


def test_pooled_tls_connection_with_own_login():
    for book in BOOKS:
        assert login_url("postgresql://owner:x@ep-a.eu.neon.tech/neondb?sslmode=require", book, "p") == f"postgresql://predyktor_{book}_{LAND.get(book, 'de')}_ingest_login_prod:p@ep-a-pooler.eu.neon.tech/neondb?sslmode=require"


def test_every_book_has_a_worker_and_a_role():
    root = Path(__file__).resolve().parent.parent
    migration = "".join((root / "migrations" / f).read_text(encoding="utf-8") for f in MIGRATIONS.values())
    for book in BOOKS:
        toml = (root / f"wrangler.{book}-{LAND.get(book, 'de')}.production.toml").read_text(encoding="utf-8")
        assert f'name = "{names(book)["worker"]}"' in toml and names(book)["group"] in toml and f"'{book}_{LAND.get(book, 'de')}'" in migration


def test_work_can_be_limited_to_named_books():
    assert chosen(None) == chosen("") == BOOKS and chosen("sportingbet bet365") == ("sportingbet", "bet365")
    for bad in ("inna", "betano betano"):
        with pytest.raises(SystemExit):
            chosen(bad)
