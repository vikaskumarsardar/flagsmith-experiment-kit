#!/bin/sh
# "Your own" Postgres warehouse for the `kafka` compose profile. Runs once, when its volume is created.
# The SQL is Flagsmith's own setup script from docs/experimentation/connect-a-warehouse/postgresql.md:
# Flagsmith doesn't create or alter this table, so the columns and types must stay exactly like this.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v wh_password="$WAREHOUSE_DB_PASSWORD" <<'SQL'
CREATE SCHEMA IF NOT EXISTS flagsmith_exp;
CREATE TABLE IF NOT EXISTS flagsmith_exp.events (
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
CREATE INDEX IF NOT EXISTS events_env_event_feature_ts ON flagsmith_exp.events (environment_key, event, feature_name, timestamp);
CREATE INDEX IF NOT EXISTS events_env_event_identifier_ts ON flagsmith_exp.events (environment_key, event, identifier, timestamp);
-- The dedicated user Flagsmith (results) and warehouse delivery (inserts) connect as.
CREATE USER flagsmith_warehouse PASSWORD :'wh_password';
GRANT USAGE ON SCHEMA flagsmith_exp TO flagsmith_warehouse;
GRANT SELECT, INSERT ON flagsmith_exp.events TO flagsmith_warehouse;
SQL
