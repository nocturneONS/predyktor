from scripts.provision_france import hyperdrive_body


def test_hyperdrive_uses_direct_host_and_own_login():
    body = hyperdrive_body("postgresql://neondb_owner:tajne@ep-x-1-pooler.eu.aws.neon.tech/neondb?sslmode=require", "nowe")
    assert body["origin"] == {"scheme": "postgres", "host": "ep-x-1.eu.aws.neon.tech", "port": 5432, "database": "neondb", "user": "predyktor_france_ingest_login_prod", "password": "nowe"}
    assert body["caching"] == {"disabled": True} and "tajne" not in str(body)
