/**
 * npm run bootstrap
 * Turns a fresh self-hosted Flagsmith into a ready-to-experiment one:
 * admin user → organisation → project → Development environment → org API key
 * → server-side key → warehouse (an already-connected production warehouse if there is one,
 * otherwise the local "Flagsmith database"). Writes the keys to .env.
 * Safe to run again: it reuses anything that already exists.
 */
import { randomBytes } from 'node:crypto';
import { Api, ApiError, publicPost } from './lib/api.js';
import { apiUrl, env, writeEnv } from './lib/env.js';
import { FLAGSMITH_DB_CONFIG, isClickHouseManaged, isExternalClickHouse, isExternalPostgres, isFlagsmithDb, planWarehouse, warehouseMode, type WarehouseMode } from './lib/warehouse.js';

const log = (s: string) => console.log(`  ✓ ${s}`);

async function waitForFlagsmith() {
  const health = apiUrl().replace(/api\/v1\/$/, 'health/liveness/');
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(health)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Flagsmith is not answering at ${health}. Is \`docker compose up -d\` running?`);
}

/** The warehouse connection bootstrap creates in each mode (bodies verified against Flagsmith v2.295.2). */
function newWarehouseConnection(mode: WarehouseMode) {
  if (mode === 'clickhouse') {
    // The `flagsmith` type takes no config: it reads the API's EXPERIMENTATION_CLICKHOUSE_URL.
    return { warehouse_type: 'flagsmith', name: 'Flagsmith (ClickHouse)' };
  }
  if (mode === 'external-postgres') {
    // Defaults point at the kit's stand-in warehouse (service `warehouse-db`); set WAREHOUSE_DB_* for your own.
    return {
      warehouse_type: 'postgres',
      name: 'Your Postgres warehouse',
      config: {
        host: process.env.WAREHOUSE_DB_HOST || 'warehouse-db',
        port: Number(process.env.WAREHOUSE_DB_PORT || 5432),
        database: process.env.WAREHOUSE_DB_NAME || 'warehouse',
        schema: process.env.WAREHOUSE_DB_SCHEMA || 'flagsmith_exp',
        username: process.env.WAREHOUSE_DB_USER || 'flagsmith_warehouse',
        sslmode: process.env.WAREHOUSE_DB_SSLMODE || 'disable',
      },
      credentials: { password: env('WAREHOUSE_DB_PASSWORD') },
    };
  }
  if (mode === 'external-clickhouse') {
    // Defaults point at the kit's stand-in (service `warehouse-clickhouse`, plain HTTP inside the Docker
    // network); set WAREHOUSE_CH_* for your own instance (usually port 8443 with WAREHOUSE_CH_SECURE=true).
    return {
      warehouse_type: 'clickhouse',
      name: 'Your ClickHouse warehouse',
      config: {
        host: process.env.WAREHOUSE_CH_HOST || 'warehouse-clickhouse',
        port: Number(process.env.WAREHOUSE_CH_PORT || 8123),
        database: process.env.WAREHOUSE_CH_DATABASE || 'flagsmith_exp',
        username: process.env.WAREHOUSE_CH_USER || 'flagsmith_warehouse',
        secure: (process.env.WAREHOUSE_CH_SECURE || 'false').toLowerCase() === 'true',
      },
      credentials: { password: env('WAREHOUSE_CH_PASSWORD') },
    };
  }
  return { warehouse_type: 'postgres', name: 'Flagsmith database', config: FLAGSMITH_DB_CONFIG };
}

/** POST one event to the ingestion server (`<base>/v1/events`, as the SDKs do). */
async function sendCheckEvent(eventsUrl: string, environmentKey: string, profile: string) {
  const url = eventsUrl.replace(/\/?$/, '/') + 'v1/events';
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Environment-Key': environmentKey },
      body: JSON.stringify({ events: [{ event: 'kit_connection_check', identifier: 'bootstrap', timestamp: Date.now() }] }),
    });
  } catch {
    throw new Error(`The ingestion server isn't answering at ${url}. Is \`docker compose --profile ${profile} up -d\` running, with COMPOSE_FILE set in .env? (docs/PRODUCTION.md)`);
  }
  const body = await res.text();
  let accepted = 0;
  try { accepted = Number(JSON.parse(body).accepted ?? 0); } catch { /* not JSON: reported below */ }
  if (!res.ok || accepted < 1) throw new Error(`Ingestion server rejected the check event (${res.status}): ${body.slice(0, 200)}`);
}

async function main() {
  // Check the settings first, so a mistake fails before anything is created.
  const mode = warehouseMode(process.env.EXPERIMENT_WAREHOUSE);
  const eventsUrl = process.env.FLAGSMITH_EVENTS_URL;
  if (mode !== 'local' && !eventsUrl) {
    throw new Error(`EXPERIMENT_WAREHOUSE=${mode} needs FLAGSMITH_EVENTS_URL=http://localhost:8080/ in .env (the ingestion server).`);
  }
  const prefix = { 'external-postgres': 'WAREHOUSE_DB', 'external-clickhouse': 'WAREHOUSE_CH' }[mode as string];
  if (prefix) {
    if (!process.env[`${prefix}_PASSWORD`]) {
      throw new Error(`EXPERIMENT_WAREHOUSE=${mode} needs ${prefix}_PASSWORD in .env (docs/PRODUCTION.md → Path 2).`);
    }
    const port = process.env[`${prefix}_PORT`];
    if (port !== undefined && port !== '' && !/^\d{1,5}$/.test(port.trim())) throw new Error(`${prefix}_PORT must be a port number (got "${port}")`);
  }
  const pipeline = {
    local: '', clickhouse: ' (ClickHouse pipeline)',
    'external-postgres': ' (Kafka → your Postgres pipeline)', 'external-clickhouse': ' (Kafka → your ClickHouse pipeline)',
  }[mode];
  console.log(`Bootstrapping self-hosted Flagsmith…${pipeline}`);
  await waitForFlagsmith();
  log('Flagsmith is up');

  // 1. Admin user: log in if it exists, otherwise sign up first
  const email = env('ADMIN_EMAIL');
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = randomBytes(12).toString('hex');
    writeEnv({ ADMIN_PASSWORD: password });
  }
  let login = await publicPost<{ key?: string }>('auth/login/', { email, password });
  if (!login.data?.key) {
    const signup = await publicPost('auth/users/', { email, password, first_name: 'Admin', last_name: 'Kit' });
    if (signup.status >= 300) {
      throw new Error(`Could not log in or sign up ${email} (${signup.status}): ${JSON.stringify(signup.data)}.
If this admin already exists, put its password in .env as ADMIN_PASSWORD.`);
    }
    login = await publicPost<{ key?: string }>('auth/login/', { email, password });
    if (!login.data?.key) throw new Error(`Signed up ${email} but login failed: ${JSON.stringify(login.data)}`);
    log(`created admin ${email}`);
  } else log(`admin ${email}`);
  const user = Api.withToken(login.data.key);

  // 2. Organisation
  const orgName = env('ORGANISATION_NAME', 'Experiment Kit');
  const orgs = await user.getAll('organisations/');
  const org = orgs.find((o) => o.name === orgName) ?? (await user.post('organisations/', { name: orgName }));
  log(`organisation "${org.name}" (#${org.id})`);

  // 3. Project
  const projectName = env('PROJECT_NAME', 'Experiment Kit');
  const projects = await user.getAll(`projects/?organisation=${org.id}`);
  const project = projects.find((p) => p.name === projectName && p.organisation === org.id)
    ?? (await user.post('projects/', { name: projectName, organisation: org.id }));
  log(`project "${project.name}" (#${project.id})`);

  // 4. Environment
  const envs = await user.getAll(`environments/?project=${project.id}`);
  const environment = envs.find((e) => e.name === 'Development' && e.project === project.id)
    ?? (await user.post('environments/', { name: 'Development', project: project.id }));
  log(`environment "Development" (client key ${environment.api_key})`);

  // 5. Org API key for the admin API. Reuse the one in .env only if it is valid for THIS org.
  let orgKey = process.env.FLAGSMITH_ORG_API_KEY;
  if (orgKey) {
    try {
      const visible = await Api.withApiKey(orgKey).getAll('organisations/');
      if (!visible.some((o) => o.id === org.id)) orgKey = undefined;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) orgKey = undefined;
      else throw e; // network or server error: don't mint a new key because of it
    }
  }
  if (!orgKey) {
    orgKey = (await user.post(`organisations/${org.id}/master-api-keys/`, { name: 'experiment-kit', is_admin: true })).key as string;
    writeEnv({ FLAGSMITH_ORG_API_KEY: orgKey }); // saved now, so a later failure can't orphan it
    log('created organisation API key');
  } else log('organisation API key already in .env');
  const admin = Api.withApiKey(orgKey);

  // 6. Server-side environment key (for the Node SDK)
  let serverKey = process.env.FLAGSMITH_SERVER_KEY;
  const serverKeys = await admin.getAll(`environments/${environment.api_key}/api-keys/`);
  if (!serverKey || !serverKeys.some((k) => k.key === serverKey && k.active)) {
    serverKey = (await admin.post(`environments/${environment.api_key}/api-keys/`, { name: 'experiment-kit-server' })).key as string;
    writeEnv({ FLAGSMITH_SERVER_KEY: serverKey, FLAGSMITH_ENVIRONMENT_KEY: environment.api_key, FLAGSMITH_PROJECT_ID: String(project.id) });
    log('created server-side key');
  } else log('server-side key already in .env');

  // 7. Warehouse: where experiment events are stored (lib/warehouse.ts decides; nothing is deleted).
  const whPath = `environments/${environment.api_key}/warehouse-connections/`;
  const plan = planWarehouse(await admin.getAll(whPath), mode);
  if (plan.action === 'error') throw new Error(plan.message);
  let wh = plan.action === 'use' ? plan.conn : await admin.post(whPath, newWarehouseConnection(mode));
  const created = plan.action === 'create';
  // Decided from the state we found, before any repair: new connections (some types come back connected at
  // once), ones that weren't connected, and ones whose pipeline check never passed (a failed earlier run)
  // get one check event through the whole pipeline. A pass is recorded in .env.
  const needsCheckEvent = created || wh.status !== 'connected' || process.env.WAREHOUSE_PIPELINE_CHECKED !== String(wh.id);
  const external = mode === 'external-postgres' || mode === 'external-clickhouse';
  if (external && !created && wh.status !== 'connected') {
    // Re-run after fixing the WAREHOUSE_* settings: push them before re-testing. Flagsmith doesn't let a
    // warehouse's host change (docs: "disconnect and create a new connection").
    const desired = newWarehouseConnection(mode) as { config: Record<string, unknown>; credentials: unknown };
    if (wh.config?.host !== desired.config.host) {
      throw new Error(`The warehouse connection points at host "${wh.config?.host}", but ${prefix}_HOST is "${desired.config.host}". `
        + 'Flagsmith can\'t change a warehouse\'s host: remove the connection (Environment Settings → Warehouse) and run bootstrap again.');
    }
    const { host: _host, ...rest } = desired.config;
    wh = await admin.req('PATCH', `${whPath}${wh.id}/`, { config: rest, credentials: desired.credentials });
    log(`updated the warehouse connection from ${prefix}_*`);
  }
  if (mode === 'clickhouse' && wh.status !== 'connected') {
    // It connects once ClickHouse has received an event: send one through the ingestion server.
    wh = await admin.post(`${whPath}${wh.id}/test-warehouse-connection/`); // created → pending_connection
    await sendCheckEvent(eventsUrl!, serverKey, 'clickhouse');
    log('sent a check event through the ingestion server');
  }
  for (let i = 0; wh.status !== 'connected' && i < (mode === 'clickhouse' ? 30 : 10); i++) {
    wh = await admin.post(`${whPath}${wh.id}/test-warehouse-connection/`);
    if (wh.status !== 'connected') await new Promise((r) => setTimeout(r, 1000));
  }
  if (wh.status !== 'connected') throw new Error(`Warehouse is "${wh.status}": ${wh.status_detail ?? 'no detail'}`);
  const kind = isFlagsmithDb(wh) ? 'Flagsmith database' : isClickHouseManaged(wh) ? 'ClickHouse via ingestion server'
    : isExternalPostgres(wh) ? 'your Postgres via Kafka + warehouse delivery'
      : isExternalClickHouse(wh) ? 'your ClickHouse via Kafka + warehouse delivery' : `${wh.warehouse_type}, external`;
  log(`warehouse "${wh.name}" (${kind}, status: ${wh.status})`);
  if (external && needsCheckEvent) {
    // Connected means Flagsmith verified the table and permissions. Also check, once, that the ingestion
    // server takes our key and hands events to Kafka (this writes one `kit_connection_check` row).
    await sendCheckEvent(eventsUrl!, serverKey, mode === 'external-clickhouse' ? 'kafka-clickhouse' : 'kafka');
    writeEnv({ WAREHOUSE_PIPELINE_CHECKED: String(wh.id) });
    log('ingestion server accepted a check event (→ Kafka → warehouse delivery)');
  }

  writeEnv({
    FLAGSMITH_ORG_API_KEY: orgKey,
    FLAGSMITH_ENVIRONMENT_KEY: environment.api_key,
    FLAGSMITH_SERVER_KEY: serverKey,
    FLAGSMITH_PROJECT_ID: String(project.id),
  });
  console.log(`\nDone. Keys written to .env.
Dashboard: ${apiUrl().replace(/api\/v1\/$/, '')}  (log in as ${email}, password in .env → ADMIN_PASSWORD)`);
}

main().catch((e) => { console.error(`\n✗ ${e.message}`); process.exit(1); });
