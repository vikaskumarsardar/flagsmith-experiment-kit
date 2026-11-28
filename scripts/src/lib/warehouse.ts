/**
 * Which experiment warehouse an environment uses.
 *
 * Local default: the "Flagsmith database" warehouse, a `postgres` connection whose config is exactly
 * {"source":"flagsmith_database"}, so events land in Flagsmith's own Postgres
 * (upstream: api/experimentation/warehouses/postgres.py → is_flagsmith_database_config).
 * Production: any warehouse already connected in Flagsmith (ClickHouse, Postgres, Databricks…)
 * is used as it is. We never replace a working connection.
 */
export type WarehouseConnection = { id: number; warehouse_type: string; status: string; name: string; config?: any };

export const FLAGSMITH_DB_CONFIG = { source: 'flagsmith_database' } as const;

export const isFlagsmithDb = (c: WarehouseConnection) =>
  c.warehouse_type === 'postgres' && c.config?.source === FLAGSMITH_DB_CONFIG.source;

export type WarehousePlan =
  | { action: 'use'; conn: WarehouseConnection; remove: WarehouseConnection[] }
  | { action: 'create'; remove: WarehouseConnection[] }
  | { action: 'error'; message: string };

/** Decide what bootstrap does with an environment's existing warehouse connections. */
export function planWarehouse(conns: WarehouseConnection[]): WarehousePlan {
  // A `flagsmith`-type connection is Flagsmith Cloud's managed warehouse. On self-hosted it never
  // connects (an earlier version of bootstrap created one by mistake), so an unconnected one is removed.
  const remove = conns.filter((c) => c.warehouse_type === 'flagsmith' && c.status !== 'connected');
  const rest = conns.filter((c) => !remove.includes(c));

  // 1. Whatever is already connected wins, local or production (the same rule as activeWarehouse).
  const connected = rest.find((c) => c.status === 'connected');
  if (connected) return { action: 'use', conn: connected, remove };
  // 2. Not connected yet but not failed: use it, and bootstrap tests the connection.
  const local = rest.find(isFlagsmithDb);
  if (local) return { action: 'use', conn: local, remove };
  const settingUp = rest.find((c) => c.status === 'created' || c.status === 'pending_connection');
  if (settingUp) return { action: 'use', conn: settingUp, remove };
  // 3. Only failed ones: stop and say how to fix it.
  if (rest.length) {
    const c = rest[0];
    return {
      action: 'error',
      message: `This environment has a "${c.warehouse_type}" warehouse ("${c.name}") that isn't connected (status: ${c.status}). `
        + 'Fix it in the dashboard (Environment Settings → Warehouse), or remove it to use the Flagsmith database.',
    };
  }
  return { action: 'create', remove };
}

/** The connection that's actually receiving events: a connected one if there is any. */
export const activeWarehouse = (conns: WarehouseConnection[]) =>
  conns.find((c) => c.status === 'connected') ?? conns[0];
