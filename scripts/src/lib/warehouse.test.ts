import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeWarehouse, planWarehouse, warehouseMode, type WarehouseConnection } from './warehouse.js';

const conn = (id: number, warehouse_type: string, status: string, config?: any): WarehouseConnection =>
  ({ id, warehouse_type, status, name: `${warehouse_type}-${id}`, config });
const flagsmithDb = (id: number, status = 'connected') => conn(id, 'postgres', status, { source: 'flagsmith_database' });
const usedId = (plan: ReturnType<typeof planWarehouse>) => (plan.action === 'use' ? plan.conn.id : plan.action);

// ── Local mode (default) ──
test('fresh environment → create the Flagsmith database warehouse', () => {
  assert.deepEqual(planWarehouse([]), { action: 'create' });
});

test('existing Flagsmith database warehouse is reused', () => {
  assert.equal(usedId(planWarehouse([flagsmithDb(1)])), 1);
});

test('a connected production warehouse (ClickHouse) is used as-is, nothing created', () => {
  assert.equal(usedId(planWarehouse([conn(7, 'clickhouse', 'connected')])), 7);
});

test('a connected external Postgres warehouse is not mistaken for the Flagsmith database', () => {
  assert.equal(usedId(planWarehouse([conn(3, 'postgres', 'connected', { host: 'warehouse.internal' })])), 3);
});

test('a connected production warehouse wins over a broken local one', () => {
  assert.equal(usedId(planWarehouse([flagsmithDb(1, 'errored'), conn(7, 'clickhouse', 'connected')])), 7);
});

test('a production warehouse that was just added (pending) is used, so bootstrap can test it', () => {
  assert.equal(usedId(planWarehouse([conn(8, 'clickhouse', 'pending_connection')])), 8);
});

test('an external warehouse that failed stops bootstrap with a clear message', () => {
  const plan = planWarehouse([conn(4, 'databricks', 'errored')]);
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /databricks.*isn't connected.*errored/);
});

test('local mode never deletes or replaces a pending ClickHouse-pipeline connection', () => {
  const plan = planWarehouse([conn(2, 'flagsmith', 'pending_connection')]);
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /EXPERIMENT_WAREHOUSE=clickhouse/);
});

test('local mode uses a ClickHouse-pipeline connection that is already connected', () => {
  assert.equal(usedId(planWarehouse([conn(5, 'flagsmith', 'connected')])), 5);
});

// ── ClickHouse mode (compose profile `clickhouse`) ──
test('clickhouse mode: fresh environment → create the flagsmith-type (ClickHouse) warehouse', () => {
  assert.deepEqual(planWarehouse([], 'clickhouse'), { action: 'create' });
});

test('clickhouse mode: a pending flagsmith-type connection is kept and used', () => {
  assert.equal(usedId(planWarehouse([conn(2, 'flagsmith', 'pending_connection')], 'clickhouse')), 2);
});

test('clickhouse mode: an errored one is used too, so a fixed URL recovers on re-run', () => {
  assert.equal(usedId(planWarehouse([conn(2, 'flagsmith', 'errored')], 'clickhouse')), 2);
});

test('clickhouse mode: an environment already on the local Postgres warehouse is refused', () => {
  const plan = planWarehouse([flagsmithDb(1)], 'clickhouse');
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /already uses.*down -v/);
});

// ── Doctor and bootstrap agree ──
test('activeWarehouse prefers the connected connection (local mode)', () => {
  assert.equal(activeWarehouse([conn(1, 'clickhouse', 'errored'), flagsmithDb(2)]).id, 2);
  assert.equal(activeWarehouse([conn(1, 'clickhouse', 'errored')]).id, 1);
});

test('bootstrap and doctor agree, in both modes', () => {
  const local = [flagsmithDb(1, 'errored'), conn(7, 'clickhouse', 'connected')];
  assert.equal(usedId(planWarehouse(local)), activeWarehouse(local).id);
  const both = [flagsmithDb(1), conn(2, 'flagsmith', 'connected')];
  assert.equal(usedId(planWarehouse(both, 'clickhouse')), activeWarehouse(both, 'clickhouse').id);
  assert.equal(activeWarehouse(both, 'clickhouse').id, 2);
});

test('warehouseMode parses EXPERIMENT_WAREHOUSE', () => {
  assert.equal(warehouseMode(undefined), 'local');
  assert.equal(warehouseMode(''), 'local');
  assert.equal(warehouseMode('ClickHouse'), 'clickhouse');
  assert.equal(warehouseMode('external-postgres'), 'external-postgres');
  assert.equal(warehouseMode('external-clickhouse'), 'external-clickhouse');
  assert.throws(() => warehouseMode('kafka'), /must be one of local, clickhouse, external-postgres, external-clickhouse/);
});

// ── External-Postgres mode (compose profile `kafka`) ──
test('external-postgres mode: fresh environment → create the Postgres connection', () => {
  assert.deepEqual(planWarehouse([], 'external-postgres'), { action: 'create' });
});

test('external-postgres mode: an existing external Postgres connection is reused, even if errored', () => {
  assert.equal(usedId(planWarehouse([conn(3, 'postgres', 'errored', { host: 'warehouse-db' })], 'external-postgres')), 3);
});

test('external-postgres mode: the local "Flagsmith database" is not mistaken for your own Postgres', () => {
  const plan = planWarehouse([flagsmithDb(1)], 'external-postgres');
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /external Postgres pipeline.*down -v/);
});

test('doctor follows external-postgres mode', () => {
  const conns = [flagsmithDb(1), conn(3, 'postgres', 'connected', { host: 'warehouse-db' })];
  assert.equal(activeWarehouse(conns, 'external-postgres').id, 3);
});

test('local mode points an unconnected Path 2 connection back to its mode, instead of suggesting removal', () => {
  const plan = planWarehouse([conn(3, 'postgres', 'errored', { host: 'warehouse-db' })]);
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /EXPERIMENT_WAREHOUSE=external-postgres.*--profile kafka/);
});

// ── External-ClickHouse mode (compose profile `kafka-clickhouse`) ──
test('external-clickhouse mode: fresh environment → create the clickhouse connection', () => {
  assert.deepEqual(planWarehouse([], 'external-clickhouse'), { action: 'create' });
});

test('external-clickhouse mode: path 1\'s flagsmith-type ClickHouse is not mistaken for your own ClickHouse', () => {
  const plan = planWarehouse([conn(2, 'flagsmith', 'connected')], 'external-clickhouse');
  assert.equal(plan.action, 'error');
  assert.match(plan.action === 'error' ? plan.message : '', /external ClickHouse pipeline/);
});

test('external-clickhouse mode: an existing (even errored) clickhouse connection is reused; doctor agrees', () => {
  const conns = [conn(9, 'clickhouse', 'errored', { host: 'warehouse-clickhouse' })];
  assert.equal(usedId(planWarehouse(conns, 'external-clickhouse')), 9);
  assert.equal(activeWarehouse(conns, 'external-clickhouse').id, 9);
});

test('local mode: an errored own ClickHouse points back to the kit\'s ClickHouse pipeline, never "remove it"', () => {
  const plan = planWarehouse([conn(9, 'clickhouse', 'errored', { host: 'warehouse-clickhouse' })]);
  assert.equal(plan.action, 'error');
  const msg = plan.action === 'error' ? plan.message : '';
  assert.match(msg, /EXPERIMENT_WAREHOUSE=external-clickhouse.*--profile kafka-clickhouse/);
  assert.doesNotMatch(msg, /remove it/);
});
