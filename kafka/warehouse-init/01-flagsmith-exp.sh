#!/bin/sh
# Flagsmith's Postgres warehouse setup: the events table, Flagsmith's user and its grants.
# Runs in two places:
#   - the stand-in `warehouse-db` (profile kafka), once, when its volume is created;
#   - `docker compose run --rm warehouse-setup-postgres`, against your own database (PGHOST etc. set by compose).
# The SQL is Flagsmith's own setup script from docs/experimentation/connect-a-warehouse/postgresql.md:
# Flagsmith doesn't create or alter this table, so the columns and types must stay exactly like this.
# Idempotent: a re-run only resets the user's password.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -v wh_user="${WAREHOUSE_DB_USER:-flagsmith_warehouse}" -v wh_schema="${WAREHOUSE_DB_SCHEMA:-flagsmith_exp}" \
  -v wh_password="$WAREHOUSE_DB_PASSWORD" <<'SQL'
CREATE SCHEMA IF NOT EXISTS :"wh_schema";
SET search_path TO :"wh_schema";
CREATE TABLE IF NOT EXISTS events (
  environment_key TEXT NOT NULL,
  event           TEXT NOT NULL,
  feature_name    TEXT,
  timestamp       TIMESTAMPTZ NOT NULL,
  collected_at    TIMESTAMPTZ,
  identifier      TEXT NOT NULL,
  value           TEXT,
  traits          TEXT,
  metadata        TEXT,
  sdk_language    TEXT,
  sdk_version     TEXT
);
CREATE INDEX IF NOT EXISTS events_env_event_feature_ts ON events (environment_key, event, feature_name, timestamp);
CREATE INDEX IF NOT EXISTS events_env_event_identifier_ts ON events (environment_key, event, identifier, timestamp);
-- The dedicated user Flagsmith (results) and warehouse delivery (inserts) connect as.
SELECT format('CREATE USER %I', :'wh_user') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'wh_user') \gexec
ALTER USER :"wh_user" PASSWORD :'wh_password';
GRANT USAGE ON SCHEMA :"wh_schema" TO :"wh_user";
GRANT SELECT, INSERT ON events TO :"wh_user";
SQL
