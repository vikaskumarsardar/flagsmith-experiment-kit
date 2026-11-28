#!/bin/sh
# "Your own" ClickHouse warehouse for the `kafka-clickhouse` compose profile. Runs once, when its volume is created,
# after 01-events.sql (Flagsmith's events table, shared with path 1). The user and grants are Flagsmith's own setup
# SQL from docs/experimentation/connect-a-warehouse/clickhouse.md.
set -e
case "$WAREHOUSE_CH_PASSWORD" in
  *\'*|*\\*) echo "WAREHOUSE_CH_PASSWORD must not contain ' or \\ (use e.g. openssl rand -hex 16)" >&2; exit 1 ;;
esac
clickhouse client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery <<SQL
CREATE USER IF NOT EXISTS flagsmith_warehouse IDENTIFIED WITH sha256_password BY '${WAREHOUSE_CH_PASSWORD}';
GRANT SELECT, INSERT ON flagsmith_exp.events TO flagsmith_warehouse;
GRANT SHOW TABLES, SHOW COLUMNS ON flagsmith_exp.* TO flagsmith_warehouse;
-- Not in Flagsmith's docs, but required: warehouse delivery 0.5.0 inserts with the input() table function,
-- and ClickHouse requires CREATE TEMPORARY TABLE ON *.* for any table function. Without it every insert
-- fails with "Not enough privileges ... CREATE TEMPORARY TABLE" (ACCESS_DENIED, code 497).
GRANT CREATE TEMPORARY TABLE ON *.* TO flagsmith_warehouse;
SQL
