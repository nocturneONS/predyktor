-- Create non-login provider role principals first. Credentials are deliberately
-- provisioned later through the approved secure Neon/Cloudflare path; do not put
-- passwords or connection strings in this migration or Git.
CREATE ROLE predyktor_sts_ingest
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE predyktor_betfan_ingest
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE predyktor_efortuna_ingest
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE predyktor_lvbet_ingest
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE predyktor_superbet_ingest
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE predyktor_betclic_ingest
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;

-- Dedicated admin DB principal. It remains NOLOGIN until the Admin API Worker
-- has a separate connection and the secure credential path is ready.
CREATE ROLE predyktor_admin_api
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
