/**
 * npm run bootstrap
 * Turns a fresh self-hosted Flagsmith into a ready-to-experiment one:
 * admin user → organisation → project → Development environment → org API key
 * → server-side key → "Flagsmith database" warehouse. Writes the keys to .env.
 * Safe to run again: it reuses anything that already exists.
 */
import { randomBytes } from 'node:crypto';
import { Api, ApiError, publicPost } from './lib/api.js';
import { apiUrl, env, writeEnv } from './lib/env.js';

const log = (s: string) => console.log(`  ✓ ${s}`);

async function waitForFlagsmith() {
  const health = apiUrl().replace(/api\/v1\/$/, 'health/liveness/');
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(health)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Flagsmith is not answering at ${health}. Is \`docker compose up -d\` running?`);
}

async function main() {
  console.log('Bootstrapping self-hosted Flagsmith…');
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
    log('created organisation API key');
  } else log('organisation API key already in .env');
  const admin = Api.withApiKey(orgKey);

  // 6. Server-side environment key (for the Node SDK)
  let serverKey = process.env.FLAGSMITH_SERVER_KEY;
  const serverKeys = await admin.getAll(`environments/${environment.api_key}/api-keys/`);
  if (!serverKey || !serverKeys.some((k) => k.key === serverKey && k.active)) {
    serverKey = (await admin.post(`environments/${environment.api_key}/api-keys/`, { name: 'experiment-kit-server' })).key as string;
    log('created server-side key');
  } else log('server-side key already in .env');

  // 7. Warehouse: "Flagsmith database" stores SDK events in Flagsmith's own Postgres.
  //    It's a `postgres` connection whose config is exactly {"source":"flagsmith_database"}
  //    (upstream: api/experimentation/warehouses/postgres.py → is_flagsmith_database_config).
  const whPath = `environments/${environment.api_key}/warehouse-connections/`;
  const FLAGSMITH_DB = { source: 'flagsmith_database' };
  const isFlagsmithDb = (c: any) => c.warehouse_type === 'postgres' && c.config?.source === FLAGSMITH_DB.source;
  let conns = await admin.getAll(whPath);
  // An earlier version of this script created a `flagsmith`-type connection, which can't
  // store events on self-hosted installs. Replace it.
  for (const legacy of conns.filter((c) => c.warehouse_type === 'flagsmith')) {
    await admin.req('DELETE', `${whPath}${legacy.id}/`);
    log(`removed legacy "${legacy.warehouse_type}" warehouse #${legacy.id}`);
  }
  conns = conns.filter((c) => c.warehouse_type !== 'flagsmith');
  let wh = conns.find(isFlagsmithDb);
  if (!wh && conns.length) {
    throw new Error(`This environment already has a "${conns[0].warehouse_type}" warehouse ("${conns[0].name}"). Remove it in the dashboard or use a fresh environment.`);
  }
  wh ??= await admin.post(whPath, { warehouse_type: 'postgres', name: 'Flagsmith database', config: FLAGSMITH_DB });
  for (let i = 0; wh.status !== 'connected' && i < 10; i++) {
    wh = await admin.post(`${whPath}${wh.id}/test-warehouse-connection/`);
    if (wh.status !== 'connected') await new Promise((r) => setTimeout(r, 1000));
  }
  if (wh.status !== 'connected') throw new Error(`Warehouse is "${wh.status}": ${wh.status_detail ?? 'no detail'}`);
  log(`warehouse "${wh.name}" (${wh.warehouse_type}, status: ${wh.status})`);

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
