/**
 * Which experiment warehouse an environment uses.
 *
 * Local default: the "Flagsmith database" warehouse, a `postgres` connection whose config is exactly
 * {"source":"flagsmith_database"}, so events land in Flagsmith's own Postgres
 * (upstream: api/experimentation/warehouses/postgres.py → is_flagsmith_database_config).
 * ClickHouse mode (compose profile `clickhouse`, EXPERIMENT_WAREHOUSE=clickhouse): the `flagsmith`
 * warehouse type, which reads from the API's EXPERIMENTATION_CLICKHOUSE_URL and becomes connected
 * once ClickHouse has received an event (Flagsmith v2.295.2, experimentation/services.py).
 * Production with your own warehouse: any connection already connected is used as it is.
 * Nothing here ever deletes a connection.
 */
export type WarehouseConnection = { id: number; warehouse_type: string; status: string; name: string; config?: any };
export type WarehouseMode = 'local' | 'clickhouse';

export const FLAGSMITH_DB_CONFIG = { source: 'flagsmith_database' } as const;

export const isFlagsmithDb = (c: WarehouseConnection) =>
  c.warehouse_type === 'postgres' && c.config?.source === FLAGSMITH_DB_CONFIG.source;
export const isClickHouseManaged = (c: WarehouseConnection) => c.warehouse_type === 'flagsmith';

export function warehouseMode(value: string | undefined): WarehouseMode {
  const v = (value || 'local').toLowerCase();
  if (v !== 'local' && v !== 'clickhouse') throw new Error(`EXPERIMENT_WAREHOUSE must be "local" or "clickhouse" (got "${value}")`);
  return v;
}

export type WarehousePlan =
  | { action: 'use'; conn: WarehouseConnection }
  | { action: 'create' }
  | { action: 'error'; message: string };

/** Decide what bootstrap does with an environment's existing warehouse connections. */
export function planWarehouse(conns: WarehouseConnection[], mode: WarehouseMode = 'local'): WarehousePlan {
  return mode === 'clickhouse' ? planClickHouse(conns) : planLocal(conns);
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
        + 'Set EXPERIMENT_WAREHOUSE=clickhouse in .env and run `docker compose --profile clickhouse up -d` (README → Going to production → Path 1).',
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
    return {
      action: 'error',
      message: `This environment has a "${c.warehouse_type}" warehouse ("${c.name}") that isn't connected (status: ${c.status}). `
        + 'Fix it in the dashboard (Environment Settings → Warehouse), or remove it to use the Flagsmith database.',
    };
  }
  return { action: 'create' };
}

function planClickHouse(conns: WarehouseConnection[]): WarehousePlan {
  // Any status, errored included: bootstrap re-tests it and sends a check event, so a fixed
  // EXPERIMENTATION_CLICKHOUSE_URL recovers on the next run.
  const managed = conns.find(isClickHouseManaged);
  if (managed) return { action: 'use', conn: managed };
  const other = conns[0];
  if (other) {
    return {
      action: 'error',
      message: `This environment already uses a "${other.warehouse_type}" warehouse ("${other.name}"). `
        + 'For the ClickHouse pipeline start from a fresh instance (docker compose down -v), or remove that warehouse in the dashboard.',
    };
  }
  return { action: 'create' };
}

/** The connection that's receiving events. In ClickHouse mode that's the ClickHouse one. */
export function activeWarehouse(conns: WarehouseConnection[], mode: WarehouseMode = 'local') {
  if (mode === 'clickhouse') {
    const managed = conns.find(isClickHouseManaged);
    if (managed) return managed;
  }
  return conns.find((c) => c.status === 'connected') ?? conns[0];
}
