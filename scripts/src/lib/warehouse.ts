/**
 * Which experiment warehouse an environment uses.
 *
 * Local default: the "Flagsmith database" warehouse, a `postgres` connection whose config is exactly
 * {"source":"flagsmith_database"}, so events land in Flagsmith's own Postgres
 * (upstream: api/experimentation/warehouses/postgres.py → is_flagsmith_database_config).
 * ClickHouse mode (compose profile `clickhouse`, EXPERIMENT_WAREHOUSE=clickhouse): the `flagsmith`
 * warehouse type, which reads from the API's EXPERIMENTATION_CLICKHOUSE_URL and becomes connected
 * once ClickHouse has received an event (Flagsmith v2.295.2, experimentation/services.py).
 * External-Postgres mode (compose profile `kafka`, EXPERIMENT_WAREHOUSE=external-postgres): a `postgres`
 * connection to your own database, fed by Flagsmith's ingestion server → Kafka → warehouse delivery.
 * External-ClickHouse mode (profile `kafka-clickhouse`, EXPERIMENT_WAREHOUSE=external-clickhouse): the same
 * pipeline into your own ClickHouse (a `clickhouse` connection; not the `flagsmith` type of path 1).
 * Production with your own warehouse: any connection already connected is used as it is.
 * Nothing here ever deletes a connection.
 */
export type WarehouseConnection = { id: number; warehouse_type: string; status: string; name: string; config?: any };
export const WAREHOUSE_MODES = ['local', 'clickhouse', 'external-postgres', 'external-clickhouse'] as const;
export type WarehouseMode = (typeof WAREHOUSE_MODES)[number];

export const FLAGSMITH_DB_CONFIG = { source: 'flagsmith_database' } as const;

export const isFlagsmithDb = (c: WarehouseConnection) =>
  c.warehouse_type === 'postgres' && c.config?.source === FLAGSMITH_DB_CONFIG.source;
export const isClickHouseManaged = (c: WarehouseConnection) => c.warehouse_type === 'flagsmith';
export const isExternalPostgres = (c: WarehouseConnection) => c.warehouse_type === 'postgres' && !isFlagsmithDb(c);
export const isExternalClickHouse = (c: WarehouseConnection) => c.warehouse_type === 'clickhouse';

export function warehouseMode(value: string | undefined): WarehouseMode {
  const v = (value || 'local').toLowerCase();
  if (!(WAREHOUSE_MODES as readonly string[]).includes(v)) {
    throw new Error(`EXPERIMENT_WAREHOUSE must be one of ${WAREHOUSE_MODES.join(', ')} (got "${value}")`);
  }
  return v as WarehouseMode;
}

export type WarehousePlan =
  | { action: 'use'; conn: WarehouseConnection }
  | { action: 'create' }
  | { action: 'error'; message: string };

/** Decide what bootstrap does with an environment's existing warehouse connections. */
export function planWarehouse(conns: WarehouseConnection[], mode: WarehouseMode = 'local'): WarehousePlan {
  if (mode === 'clickhouse') return planPipeline(conns, isClickHouseManaged, 'ClickHouse');
  if (mode === 'external-postgres') return planPipeline(conns, isExternalPostgres, 'external Postgres');
  if (mode === 'external-clickhouse') return planPipeline(conns, isExternalClickHouse, 'external ClickHouse');
  return planLocal(conns);
}

function planLocal(conns: WarehouseConnection[]): WarehousePlan {
  // 1. Whatever is already connected wins, local or your own production warehouse.
  const connected = conns.find((c) => c.status === 'connected');
  if (connected) return { action: 'use', conn: connected };
  // 2. A ClickHouse-pipeline connection that isn't connected yet belongs to the other mode: never touch it.
  const managed = conns.find(isClickHouseManaged);
  if (managed) {
    return {
      action: 'error',
      message: `This environment uses the ClickHouse pipeline ("${managed.name}", ${managed.status}). `
        + 'Set EXPERIMENT_WAREHOUSE=clickhouse in .env and run `docker compose --profile clickhouse up -d` (docs/PRODUCTION.md → Path 1).',
    };
  }
  const own = conns.find(isExternalPostgres);
  if (own) {
    return {
      action: 'error',
      message: `This environment uses your own Postgres warehouse ("${own.name}", ${own.status}). `
        + 'Set EXPERIMENT_WAREHOUSE=external-postgres in .env and run `docker compose --profile kafka up -d` (docs/PRODUCTION.md → Path 2).',
    };
  }
  // 3. Not connected yet but not failed: use it, and bootstrap tests the connection.
  const local = conns.find(isFlagsmithDb);
  if (local) return { action: 'use', conn: local };
  const settingUp = conns.find((c) => c.status === 'created' || c.status === 'pending_connection');
  if (settingUp) return { action: 'use', conn: settingUp };
  // 4. Only failed ones: stop and say how to fix it.
  if (conns.length) {
    const c = conns[0];
    const kitHint = isExternalClickHouse(c)
      ? ' If you set it up with the kit\'s ClickHouse pipeline, set EXPERIMENT_WAREHOUSE=external-clickhouse and run `docker compose --profile kafka-clickhouse up -d` (docs/PRODUCTION.md); re-running bootstrap then repairs it.'
      : '';
    return {
      action: 'error',
      message: `This environment has a "${c.warehouse_type}" warehouse ("${c.name}") that isn't connected (status: ${c.status}). `
        + `Fix it in the dashboard (Environment Settings → Warehouse).${kitHint}`,
    };
  }
  return { action: 'create' };
}

/** ClickHouse / external-Postgres pipelines: use this mode's connection, or create it on a clean environment. */
function planPipeline(conns: WarehouseConnection[], isMine: (c: WarehouseConnection) => boolean, label: string): WarehousePlan {
  // Any status, errored included: bootstrap re-tests it, so fixed settings recover on the next run.
  const mine = conns.find(isMine);
  if (mine) return { action: 'use', conn: mine };
  const other = conns[0];
  if (other) {
    return {
      action: 'error',
      message: `This environment already uses a "${other.warehouse_type}" warehouse ("${other.name}"). `
        + `For the ${label} pipeline start from a fresh instance (docker compose down -v), or remove that warehouse in the dashboard.`,
    };
  }
  return { action: 'create' };
}

/** The connection that's receiving events. In ClickHouse mode that's the ClickHouse one. */
export function activeWarehouse(conns: WarehouseConnection[], mode: WarehouseMode = 'local') {
  const mine = mode === 'clickhouse' ? conns.find(isClickHouseManaged)
    : mode === 'external-postgres' ? conns.find(isExternalPostgres)
      : mode === 'external-clickhouse' ? conns.find(isExternalClickHouse) : undefined;
  if (mine) return mine;
  return conns.find((c) => c.status === 'connected') ?? conns[0];
}
