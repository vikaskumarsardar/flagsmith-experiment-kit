import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeWarehouse, planWarehouse, type WarehouseConnection } from './warehouse.js';

const conn = (id: number, warehouse_type: string, status: string, config?: any): WarehouseConnection =>
  ({ id, warehouse_type, status, name: `${warehouse_type}-${id}`, config });
const flagsmithDb = (id: number, status = 'connected') => conn(id, 'postgres', status, { source: 'flagsmith_database' });

test('fresh environment → create the Flagsmith database warehouse', () => {
  assert.deepEqual(planWarehouse([]), { action: 'create', remove: [] });
});

test('existing Flagsmith database warehouse is reused', () => {
  const plan = planWarehouse([flagsmithDb(1)]);
  assert.equal(plan.action, 'use');
  assert.equal(plan.action === 'use' && plan.conn.id, 1);
});

test('a connected production warehouse (ClickHouse) is used as-is, nothing created', () => {
  const plan = planWarehouse([conn(7, 'clickhouse', 'connected')]);
  assert.equal(plan.action, 'use');
  assert.equal(plan.action === 'use' && plan.conn.warehouse_type, 'clickhouse');
});

test('a connected external Postgres warehouse is not mistaken for the Flagsmith database', () => {
  const plan = planWarehouse([conn(3, 'postgres', 'connected', { host: 'warehouse.internal' })]);
  assert.equal(plan.action === 'use' && plan.conn.id, 3);
});

test('a connected production warehouse wins over a broken local one', () => {
  const plan = planWarehouse([flagsmithDb(1, 'errored'), conn(7, 'clickhouse', 'connected')]);
  assert.equal(plan.action === 'use' && plan.conn.id, 7);
});

test('a production warehouse that was just added (pending) is used, so bootstrap can test it', () => {
  const plan = planWarehouse([conn(8, 'clickhouse', 'pending_connection')]);
  assert.equal(plan.action === 'use' && plan.conn.id, 8);
});

test('bootstrap and doctor agree on the warehouse', () => {
  const conns = [flagsmithDb(1, 'errored'), conn(7, 'clickhouse', 'connected')];
  const plan = planWarehouse(conns);
  assert.equal(plan.action === 'use' && plan.conn.id, activeWarehouse(conns).id);
});

test('an external warehouse that failed stops bootstrap with a clear message', () => {
  const plan = planWarehouse([conn(4, 'databricks', 'errored')]);
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /databricks.*isn't connected.*errored/);
});

test('an unconnected legacy "flagsmith" connection is removed, then the local one is created', () => {
  const legacy = conn(2, 'flagsmith', 'pending_connection');
  assert.deepEqual(planWarehouse([legacy]), { action: 'create', remove: [legacy] });
});

test('a connected "flagsmith" (managed, Cloud) warehouse is kept and used', () => {
  const plan = planWarehouse([conn(5, 'flagsmith', 'connected')]);
  assert.equal(plan.action === 'use' && plan.conn.id, 5);
});

test('activeWarehouse prefers the connected connection', () => {
  assert.equal(activeWarehouse([conn(1, 'clickhouse', 'errored'), flagsmithDb(2)]).id, 2);
  assert.equal(activeWarehouse([conn(1, 'clickhouse', 'errored')]).id, 1);
});
