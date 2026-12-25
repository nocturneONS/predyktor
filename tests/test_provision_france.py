from scripts.provision_france import login_url


def test_login_url_uses_pool_and_own_login():
    want = "postgresql://predyktor_france_ingest_login_prod:nowe@ep-x-1-pooler.eu.aws.neon.tech/neondb?sslmode=require"
    assert login_url("postgresql://neondb_owner:tajne@ep-x-1.eu.aws.neon.tech/neondb?sslmode=require", "nowe") == want
    assert login_url("postgresql://neondb_owner:tajne@ep-x-1-pooler.eu.aws.neon.tech/neondb", "nowe") == want
