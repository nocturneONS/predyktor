-- Dedicated NOLOGIN role groups for the ML, results and snapshot pipelines.
-- Credentials are provisioned separately through approved Neon/Cloudflare paths.
CREATE ROLE predyktor_ml_pipeline
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;

CREATE ROLE predyktor_results_pipeline
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;

CREATE ROLE predyktor_snapshot_publisher
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
