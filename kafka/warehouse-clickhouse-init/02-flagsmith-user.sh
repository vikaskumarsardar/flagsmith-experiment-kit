#!/bin/sh
# Flagsmith's ClickHouse warehouse user and grants. Runs in two places:
#   - the stand-in `warehouse-clickhouse` (profile kafka-clickhouse), once, when its volume is created, after
#     01-events.sql (Flagsmith's events table, shared with path 1);
#   - `docker compose run --rm warehouse-setup-clickhouse`, against your own ClickHouse: then CH_HOST is set, and
#     CH_EVENTS_SQL makes it create the events table first.
# The user and grants are Flagsmith's own setup SQL from docs/experimentation/connect-a-warehouse/clickhouse.md.
# Idempotent: a re-run only resets the user's password.
set -e
USER_NAME=${WAREHOUSE_CH_USER:-flagsmith_warehouse}
case "$WAREHOUSE_CH_PASSWORD$USER_NAME" in
  *\'*|*\\*|*\`*) echo "WAREHOUSE_CH_PASSWORD and WAREHOUSE_CH_USER must not contain ' \\ or \` (use e.g. openssl rand -hex 16)" >&2; exit 1 ;;
esac
ch() {
  set -- --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery
  [ -n "${CH_HOST:-}" ] && set -- "$@" --host "$CH_HOST" --port "${CH_NATIVE_PORT:-9000}"
  [ "${CH_SECURE:-false}" = true ] && set -- "$@" --secure
  clickhouse client "$@"
}
[ -n "${CH_EVENTS_SQL:-}" ] && ch < "$CH_EVENTS_SQL"
ch <<SQL
CREATE USER IF NOT EXISTS \`${USER_NAME}\` IDENTIFIED WITH sha256_password BY '${WAREHOUSE_CH_PASSWORD}';
ALTER USER \`${USER_NAME}\` IDENTIFIED WITH sha256_password BY '${WAREHOUSE_CH_PASSWORD}';
GRANT SELECT, INSERT ON flagsmith_exp.events TO \`${USER_NAME}\`;
GRANT SHOW TABLES, SHOW COLUMNS ON flagsmith_exp.* TO \`${USER_NAME}\`;
-- Not in Flagsmith's docs, but required: warehouse delivery 0.5.0 inserts with the input() table function,
-- and ClickHouse requires CREATE TEMPORARY TABLE ON *.* for any table function. Without it every insert
-- fails with "Not enough privileges ... CREATE TEMPORARY TABLE" (ACCESS_DENIED, code 497).
GRANT CREATE TEMPORARY TABLE ON *.* TO \`${USER_NAME}\`;
SQL
