-- Read-only Postgres role for the ingestion server, as in Flagsmith/ingestion-server's README:
-- it can only read the environment-keys view (the view reads its tables with its owner's rights).
-- Idempotent, so the one-shot job can run on every `docker compose up`.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ingestion_server') THEN
    CREATE ROLE ingestion_server WITH LOGIN;
  END IF;
END
$$;
ALTER ROLE ingestion_server WITH LOGIN PASSWORD :'ingestion_password';
GRANT CONNECT ON DATABASE :"db_name" TO ingestion_server;
GRANT USAGE ON SCHEMA public TO ingestion_server;
GRANT SELECT ON experimentation_environment_keys TO ingestion_server;
