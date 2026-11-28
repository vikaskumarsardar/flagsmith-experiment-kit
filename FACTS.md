# FACTS.md — the only source of truth for Flagsmith details

**Rule:** code may only use a Flagsmith package, method, endpoint or option listed under ✅ VERIFIED.
Anything under ⚠️ UNVERIFIED must be checked first: against the running instance's
`swagger.json`, the installed package's `.d.ts` files, or a real request. Once checked,
move it to ✅ with the source. If something isn't here, look it up and don't guess.

Last updated: 2026-11-27 (S1: REST paths checked against the local instance's swagger.json and real calls)

---

## Hackathon (wemakedevs.org/hackathons/flagsmith/rules)
- ✅ Deadline **2026-11-29 20:00 IST** (14:30 UTC). Late submissions are not accepted.
- ✅ Submit: public GitHub repo; README with setup steps and how Flagsmith is used; short demo video (2–3 min suggested).
- ✅ Judging: Use of Flagsmith · Impact · Creativity · Demo video (about 25% per the how-to-win blog).
- ✅ Track 03: self-hosted Flagsmith; integrations, plugins, dev tools; **reusable** (README, sane defaults, working example).
- ✅ Track 01: clear hypothesis; versions behind a flag; metric from real events; explainable results. Simulated traffic is OK.
- ✅ An entry is judged in every track it enters.

## Self-hosting (docs.flagsmith.com/deployment-self-hosting/hosting-guides/docker + raw docker-compose.yml)
- ✅ `curl -o docker-compose.yml https://raw.githubusercontent.com/Flagsmith/flagsmith/main/docker-compose.yml`
- ✅ Services: `postgres` (postgres:15.5-alpine), `migrate-db`, `flagsmith` (serve, port 8000), `flagsmith-task-processor` (port 8001→8000). Image `docker.flagsmith.com/flagsmith/flagsmith:latest`.
- ✅ The compose file sets `EXPERIMENTATION_ENABLED: 'true'`, `DJANGO_SECRET_KEY`, `WAREHOUSE_CREDENTIALS_SECRET`, `TASK_RUN_METHOD: TASK_PROCESSOR`, `FLAGSMITH_DOMAIN: localhost:8000`.
- ✅ UI and API are both at http://localhost:8000. The API is at http://localhost:8000/api/v1/.
- ✅ First admin: the dashboard "Welcome to Flagsmith" → Get Started. Or `docker compose exec flagsmith flagsmith createsuperuser`. Or the bootstrap env vars `ALLOW_ADMIN_INITIATION_VIA_CLI=true`, `ADMIN_EMAIL`, `ORGANISATION_NAME`, `PROJECT_NAME`. **No default credentials are documented.**
- ✅ Swagger is served at `/api/v1/docs/`, and `swagger.json` exists on SaaS. Once the local instance is up, save `http://localhost:8000/api/v1/swagger.json` as the source of truth for REST paths.

## Experimentation on self-hosted (docs.flagsmith.com/experimentation/self-hosting)
- ✅ "Experimentation works in both the Open Source version and the Enterprise Edition."
- ✅ Requires `EXPERIMENTATION_ENABLED=true`, or the Warehouse tab is hidden.
- ✅ Warehouse: Environment Settings → Warehouse → **Flagsmith database** → Enable. This needs Postgres and is meant "only for trying out experimentation".
- ✅ Each environment needs one warehouse connection before an experiment can be created.
- ✅ Events older than 10 days or more than 24 hours in the future are rejected; batches over 2 MiB are rejected.
- ✅ **Events URL (corrected 2026-11-29, tested + SDK source):** @flagsmith/nodejs 9.5.0 posts to `eventsApiUrl` + `v1/events`, and `eventsApiUrl` defaults to **`https://events.api.flagsmith.com/` (Flagsmith Cloud), not to `apiUrl`** (sdk/events.js lines 10–11, 86–88). Self-hosted 2.295.2 accepts `POST /api/v1/events` **with or without** a trailing slash (both 202 `{"accepted":1}`); `eventsApiUrl = apiUrl` gives `/api/v1/v1/events` → **405**. The SDK hides send errors. **Fix:** `eventsApiUrl = "http://localhost:8000/api/"` (`shared/self-hosted.ts`). *Earlier note, wrong:* S2 blamed a missing trailing slash; that 404 was the `flagsmith` warehouse type ("This environment does not store events in Flagsmith", see below). Worth reporting upstream: the events URL silently defaults to Cloud.
- ✅ Events body: `{"events":[...]}`, header `X-Environment-Key` (the server key works). `timestamp` must be an integer (the SDK handles this).

## Experiment model (create-an-experiment, create-metrics, analyse-an-experiment)
- ✅ The flag must be **multivariate**. The current value is control. Only one active experiment per flag.
- ✅ Bucketing is deterministic per identity key. Weights sum to 100.
- ✅ While running, the flag and variations are locked. Ending is final (no restart) and freezes results.
- ✅ Metric aggregations: occurrence, count, sum, mean. (S2/S3 results: with `occurrence`, `sum == sum_squares`, so it counts each identity 0/1 and repeat clicks don't inflate it.) The event name is case-sensitive; unmatched events are silently ignored.
- ✅ Results: refresh at most once per 5 minutes. Shows Exposures, Delta, 95% credible interval, Win probability. A banner appears at 95%.

## REST (from the "set up with a coding agent" prompt; base `http://localhost:8000/api/v1/`)
- ✅ Auth header: `Authorization: Api-Key <org API key>` (Organisation Settings → API Access).
- ✅ `POST environments/<envKey>/experiment-metrics/` with body `{"name","aggregation":"occurrence","direction":"up","definition":{"version":1,"event":"<event>"}}`
- ✅ `POST environments/<envKey>/experiments/` with body `{feature, name, hypothesis, metrics:[{metric, expected_direction:"increase"}], experiment_rollout:{enabled:true, rollout_percentage:100, feature_state_value:{type:"string",value:"control"}, multivariate_feature_state_values:[{multivariate_feature_option, percentage_allocation:50}]}}`. Created **not started**.
- ✅ `POST environments/<envKey>/experiments/<id>/start/`
- ✅ `GET environments/<envKey>/warehouse-connections/`
- ✅ `POST environments/<envKey>/experiments/<id>/results/refresh/` then `GET .../results/`
- ✅ (local swagger.json, tested 2026-11-27) `POST auth/users/` {email,password,first_name,last_name} → signup · `POST auth/login/` {email,password} → `{key}`, used as `Authorization: Token <key>`
- ✅ `POST organisations/` {name} · `POST projects/` {name, organisation} (**no environments are auto-created**) · `POST environments/` {name, project} → `api_key` = client key
- ✅ `POST organisations/<id>/master-api-keys/` {name, is_admin:true} → `key` (org API key) · `POST environments/<envKey>/api-keys/` {name} → `key` starting with `ser.`
- ✅ **"Flagsmith database" warehouse = `POST environments/<envKey>/warehouse-connections/` {warehouse_type:"postgres", name, config:{"source":"flagsmith_database"}}** → status `connected` immediately. (`warehouse_type:"flagsmith"` is a different thing: it stays `pending_connection`, and `/events/` answers 404 "This environment does not store events in Flagsmith". Source: upstream api/experimentation/warehouses/postgres.py `is_flagsmith_database_config`)
- ✅ Features: `POST projects/<pid>/features/` (ListFeature: name, type STANDARD|MULTIVARIATE, initial_value, default_enabled, multivariate_options) · options: `POST projects/<pid>/features/<fid>/mv-options/` {feature, type:"unicode", string_value, key, default_percentage_allocation}
- ✅ (S3, tested) **Kill switch = `POST experiments/<id>/pause/`**: everyone gets control and `inExperiment=false`. `start/` again resumes with the same assignments. Disabling the environment feature state during a running experiment does NOT change what enrolled users see
- ✅ Experiments also have: `pause/`, `complete/`, `rollout/` (PATCH), `exposures/` + `exposures/refresh/`, and `environments/<envKey>/experiments/results/`
- ✅ SDK events endpoint exists: `POST /api/v1/events/`
- ✅ (real calls) `GET /health/liveness/` → 200 when up. List endpoints are paginated `{count,next,previous,results}`. `projects/?organisation=<id>` and `environments/?project=<id>` filters work. An org API key only sees its own org. An invalid Api-Key returns 401
- ✅ `results/refresh/` more than once per 5 min → **429** `{"detail":"…Expected available in 300 seconds."}` (fixtures/results-refresh-429.json). `exposures/` → `{exposures:{as_of, payload:{timeseries:{points[{new_identities}]}, excluded_identities}}}`. `warehouse-connections/<id>/events/` → `{events:["$flag_exposure", …], is_truncated}`
- ✅ Node `getIdentityFlags(id).getFlag(name)` evaluates with variant info and **no exposure**
- ✅ Experiment create → `status:"created"`. After `start/` → `"running"` (fixtures/experiment-*.json)
- ✅ Results shape (fixtures/results.json): `results.payload.metrics[].variants.<key>.{n,sum,sum_squares}`, `metrics[].inference.<variantKey>.{lift,ci_low,ci_high,chance_to_win}` (null when there's too little data), `payload.srm_p_value`, `payload.exposures_timeseries.points[].new_identities`, `results.is_final`, `results.as_of`. Refresh with `POST .../results/refresh/` → HTTP 202, ready in a few seconds. Warehouse connections expose `total_events_received`
- ✅ The experiment body needs `feature_state_value:{type:"string", value:"control"}` exactly. `type:"unicode"` is rejected

## JS SDKs (docs.flagsmith.com/experimentation/run-an-experiment, clients/javascript, nextjs-and-ssr)
- ✅ Client/React: `@flagsmith/flagsmith@^12.4.0`. Node: `@flagsmith/nodejs@^9.1.0` (the old `flagsmith-nodejs` package can't run experiments).
- ✅ JS init: `flagsmith.init({ environmentID, enableEvents: true, api: '<url>/api/v1/', eventProcessorConfig: { eventsApiUrl } })`. `eventProcessorConfig` requires `enableEvents`.
- ✅ JS: `identify(id)`, `getExperimentFlag(name)` (records an exposure), `trackEvent(name, {value?, identifier?})`, `trackExposureEvent`, `flushEvents()`. Events are buffered and sent every 10 seconds.
- ✅ React: `FlagsmithProvider`, `useExperiment` from `@flagsmith/flagsmith/react`. SSR: `@flagsmith/flagsmith/isomorphic`, `createFlagsmithInstance()`, `getState()`/`setState()`, and `serverState` prop.
- ✅ Node: `import { Flagsmith } from '@flagsmith/nodejs'`; `new Flagsmith({ environmentKey, enableEvents: true, apiUrl, eventProcessorConfig: { eventsApiUrl } })`; `await getExperimentFlag(flag, identifier)`; `trackEvent(name, {identifier, value})`; `await close()` flushes.
- ✅ Returned flag has `.value` and `.variant`. Exposures are deduplicated per identity.
- ✅ (Node `.d.ts`, 9.5.0) `getExperimentFlag(name, identifier, traits?) → Promise<Flag>`, `trackEvent(event, {identifier?, value?, traits?, metadata?})` (event names can't start with `$`), `trackExposureEvent(name, {identifier, ...})`, `flushEvents()`, `close(timeoutMs?)`. The returned Flag has `variant?` and `experiment?.inExperiment` (being bucketed into a variant doesn't mean being enrolled). **The SDK logs and swallows send errors**, so verify on the server.
- ✅ (run, S2) 400 sequential identities gave an exact 200/200 split at a 50% allocation.
- ✅ Server-side SDKs need the **server-side** environment key. Never ship it to the browser.

## CLI (docs.flagsmith.com/integrating-with-flagsmith/CLI)
- ✅ Install: `curl -fsSL https://get.flagsmith.com | sh` (to `~/.local/bin`). `@flagsmith/cli` on npm is the **legacy** CLI.
- ✅ `flagsmith init`, `flag list`, `flag enable`, `evaluate --identity`, `api <path>`. Env vars: `FLAGSMITH_API_KEY`, `FLAGSMITH_API_URL`/`--api-url`.
- ⚠️ `feature create`, `feature variant add --key --weight`, `feature get --json`: these appear only in the agent prompt. Check with `flagsmith --help`.
- ✅ The MCP server **can't start experiments**, so don't build on it.

## Next.js 16 (node_modules/next/dist/docs, read 2026-11-27)
- ✅ `middleware.ts` is deprecated and renamed to **`proxy.ts`**, exporting `proxy(request)` or a default export. It runs on the Node runtime by default.
- ✅ To pass a cookie set in the proxy to the same request's render: `request.cookies.set(...)` + `NextResponse.next({ request: { headers: request.headers } })`.
- ✅ `cookies()` is async. It's read-only in Server Components; setting cookies only works in Route Handlers or Server Functions.
- ✅ Root `.env` from a subfolder app: `loadEnvConfig(root, dev, undefined, /*forceReload*/ true)` in next.config.ts. Without forceReload the cached app-dir env wins. `turbopack.root` lets the app import files from outside app/.
- ✅ Node SDK `eventProcessorConfig` options: `eventsApiUrl`, `maxBuffer` (1000), `flushInterval` (10000 ms), `requestTimeoutMs` (3000).

## Production event pipeline (GitHub repos + Docker Hub, read 2026-11-28; NOT run by this kit)
- ✅ `Flagsmith/ingestion-server` and `Flagsmith/warehouse-delivery` are public and BSD-3-Clause, published to Docker Hub as **`flagsmith/events-ingestion-api`** (0.6.0) and **`flagsmith/warehouse-delivery`** (0.5.0), amd64 + arm64 (from their `publish-dockerhub.yml` and the Docker Hub tag list).
- ✅ Ingestion server (README): `POST /v1/events` (**no trailing slash**, with `X-Environment-Key`), `GET /health`. `SINK=kafka` (default) or `SINK=clickhouse`. `DATABASE_URL` points at Flagsmith's Postgres and reads the `experimentation_environment_keys` view through a read-only role. ClickHouse defaults: database `flagsmith_exp`, table `events`, and the columns must match or it exits.
- ✅ Warehouse delivery (README): reads Kafka topic `external_warehouse_events` (plus a retry topic you create yourself), needs the same `WAREHOUSE_CREDENTIALS_SECRET` as the API, and delivers to the customer's Postgres with `COPY` into `<schema>.events`.
- ✅ So the SDKs' `v1/events` (no slash) targets the ingestion server. `/api/v1/events/` (with slash) is Flagsmith API's separate "Flagsmith database" endpoint.
- ⚠️ External warehouse connections use the same `WarehouseConnection` schema as the local one (swagger.json), so the planner relies only on `warehouse_type`, `status` and `config`. No real external connection was captured.
- ✅ (Flagsmith v2.295.2 source + tested 2026-11-28) The `flagsmith` warehouse type = ClickHouse at the API setting **`EXPERIMENTATION_CLICKHOUSE_URL`** (clickhouse-driver DSN, native port 9000; the DSN path names the database). It takes no config or credentials. "Test connection" moves it created → pending_connection, and it becomes **connected when ClickHouse has ≥1 event for the environment** (stats are queried live, no cache). It isn't plan-restricted on self-hosted (`is_warehouse_type_available` returns true when not SaaS). Without the setting it stays pending forever, which is what we saw in S2.
- ✅ (tested) Ingestion server 0.6.0 with `SINK=clickhouse` + the `events.sql` table: validated at startup, accepts the server-side `ser.` key (the `experimentation_environment_keys` view includes environment API keys), 202 `{"accepted":1}`. 2,000 exposures + 246 clicks all landed in ClickHouse, and 0 in the Postgres fallback (fixtures/warehouse-connections-clickhouse.json).
- ✅ (v2.295.2 source + tested 2026-11-28) **Path 2 / customer Postgres:** `is_disallowed_host` applies only when `is_saas()`, so Docker-internal hosts work on self-hosted. Connection = `{warehouse_type:"postgres", config:{host, port, database, schema, username, sslmode}, credentials:{password}}`, and `sslmode:"disable"` is allowed on self-hosted. "Test connection" verifies schema usage, the `events` table, the column types (exactly those of Flagsmith's setup SQL) and SELECT+INSERT, giving `connected` at once. The password is write-only (not returned; fixtures/warehouse-connections-external-postgres.json).
- ✅ (tested) Warehouse delivery 0.5.0 reads the `experimentation_delivery_connections` view (every non-`flagsmith` connection) and writes `experimentation_warehousedeliverystatus`. The least-privilege role is SELECT on the view and SELECT/INSERT/UPDATE on the status table. The ingestion server with `SINK=kafka` sends events for non-`flagsmith` warehouses to `KAFKA_EXTERNAL_TOPIC`. Observed Kafka → delivery → warehouse latency is a few seconds, and 2,000 exposures + 256 clicks landed exactly.
- ✅ (tested) Two one-shot jobs that GRANT on the same database at the same moment fail with "tuple concurrently updated", so the role jobs run one after the other.
- ✅ (v2.295.2 source + tested 2026-11-28) **Path 2 / your own ClickHouse:** connection = `{warehouse_type:"clickhouse", config:{host, port (HTTP(S) interface), database, username, secure}, credentials:{password}}` (API defaults: port 8443, secure true). The API verifies at creation (it comes back `connected` at once) and only checks that the `events` table exists. `secure:false` over HTTP 8123 is accepted by the API and used by delivery (the dashboard form always forces TLS). The table is the same `events.sql` as path 1.
- ✅ **Gap in Flagsmith's ClickHouse docs (found by testing):** the documented grants (`SELECT, INSERT` + `SHOW TABLES, SHOW COLUMNS`) aren't enough. Warehouse delivery 0.5.0 inserts with `INSERT … SELECT … FROM input(…)`, and ClickHouse requires **`CREATE TEMPORARY TABLE ON *.*`** for any table function. Without it every delivery fails with code 497 ACCESS_DENIED and the connection turns `errored`. Worth reporting upstream.
- ✅ (both READMEs, read 2026-11-28) **Kafka auth:** `KAFKA_AUTH` is `scram` (the default) or `none`. `scram` = SASL/SCRAM-SHA-512 over TLS with `KAFKA_USERNAME` + `KAFKA_PASSWORD`, which MSK serves on port 9096. ⚠️ Not run by the kit (no SCRAM + TLS broker locally).
- ✅ (tested 2026-11-28, `TEST_INFRA=managed`) `?sslmode=prefer` in `DATABASE_URL` is accepted by the Flagsmith API, the ingestion server 0.6.0 and warehouse delivery 0.5.0. A non-default database name, user, warehouse schema (`experiments`) and warehouse user all work end to end. Compose `scale: 0` + `depends_on … required: false` skips a bundled container cleanly.
- ✅ Warehouse delivery 0.5.0 implements postgres, clickhouse and databricks (`warehouse_delivery/warehouses/`). The API also has `snowflake.py`, but there's no delivery code or docs page for it, so it can't receive events yet.
