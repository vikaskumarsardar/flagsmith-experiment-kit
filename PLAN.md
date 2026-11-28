# Toggle Wars — Plan

**Target:** Track 03 (self-hosted OSS, PS5 + GTA 6). Also entered in Track 01 (real A/B test, $2,000) with the same project.
**Deadline:** Sun 2026-11-29 20:00 IST. **Our deadline: Sun 14:00 IST** (6 hours of buffer).
**Stack:** TypeScript everywhere. Next.js (App Router), Node scripts via `tsx`, Docker Compose.

## What we're building
**`flagsmith-experiment-kit`** (working name): a self-hosted A/B testing starter you can clone and run.

```
git clone … && cp .env.example .env && docker compose up && npm run setup
```
gives you:
1. **Self-hosted Flagsmith** with Experimentation on and the Postgres warehouse.
2. A **Next.js demo app** with the experiment wired correctly: multivariate flag, stable ID cookie, exposure tracking, conversion `trackEvent`, and a fallback when Flagsmith is down.
3. **`npm run setup`**: creates the flag, variations, metric and experiment through the API, from a single `experiment.config.ts`.
4. **`npm run doctor`**: catches the four mistakes that ruin results (unstable ID, one-sided exposures, flat conversions, boolean flag converted late), then explains the result in plain English.
5. **`npm run traffic`**: simulated sessions, so you get a real result in the demo.

**The experiment (Track 01):** a pricing page CTA. Control "Start free trial" vs variant "Start building in 2 minutes". Metric: `signup_clicked` (occurrence, up).
*Hypothesis:* "Naming the outcome increases signup clicks vs naming the action."

## Rules so we don't hallucinate
1. **FACTS.md is the source of truth.** Only use ✅ facts. Check ⚠️ items against `swagger.json`, the `.d.ts` files, or a real request before using them.
2. **Save real API responses to `fixtures/`** before writing code that parses them.
3. **Every sprint has a gate:** a command whose output proves it's done. A sprint isn't done until its gate passes. Paste the gate output into the log below.
4. **Riskiest part first.** Sprint 2 proves the experiment loop works on self-hosted before we build on it.
5. **Scope freeze.** New ideas go in the Parking lot, not into the current sprint.
6. **No secrets in git.** Keys go in `.env` only, which is gitignored. `.env.example` has placeholders.

---

## Sprints

### S0 — Ground + scaffold (Fri 27, about 1h)
- [x] Create `flagsmith-experiment-kit/` (repo root = `wemakedevs/`), `git init`, `.gitignore`, `.env.example`, root `package.json` (npm workspaces: `app`, `scripts`)
- [x] User: create a public GitHub repo (deferred to the end; it's outward-facing)
- **Gate:** `npm install` succeeds and `git status` is clean after the first commit

### S1 — Self-hosted Flagsmith running (Fri 27, about 1.5h)
- [x] Use the official `docker-compose.yml`, pinned to an image version (not `latest`), with secrets moved to `.env`
- [x] `docker compose up -d`, then create the admin. **Automated:** `npm run bootstrap` (signup → org → project → env → keys → warehouse)
- [x] Create a project and use the Development environment. Get the client key, server key and org API key into `.env`
- [x] Enable the warehouse: Environment Settings → Warehouse → Flagsmith database
- [x] Save `http://localhost:8000/api/v1/swagger.json` to `fixtures/swagger.json`, then fill in the ⚠️ REST paths in FACTS.md
- **Gate:** `curl -H "Authorization: Api-Key $KEY" localhost:8000/api/v1/environments/$ENV/warehouse-connections/` shows a connection

### S2 — SPIKE: prove the experiment loop (Fri 27 night, about 3h) ⚠️ biggest risk
- [x] Create a multivariate flag `cta_copy` with control and variant (UI or API; record which way worked)
- [x] Create the metric and experiment with the FACTS.md REST bodies, then start it
- [x] `scripts/spike.ts` (removed in the polish pass once S2 was proven): `@flagsmith/nodejs`, up to 400 identities (default 400), `getExperimentFlag` + `trackEvent` for some of them, `close()`
- [x] Check the events URL (the ⚠️ in FACTS.md) and the SDK method names in the `.d.ts` files
- [x] Refresh results and save the JSON to `fixtures/results.json`
- **Gate:** the results endpoint shows **exposures > 0 for both variations** and conversions > 0
- **If it fails:** debug for at most 2h, then ask on the Flagsmith Discord. **Fallback:** Flagsmith Cloud for experiments plus self-hosting for the flags only (weaker for Track 03)

### S3 — Next.js demo app (Sat 28 morning, about 3h)
- [x] `app/`: a pricing page. `proxy.ts` (Next 16's renamed middleware) sets a stable `fs_uid` cookie
- [x] Server: read the variation with `getExperimentFlag` (exposure recorded server-side, so no flicker and no client key). CTA click → `POST /api/convert` → `trackEvent('signup_clicked')` with the same id
- [x] `defaultFlags` / fallback: the page still renders control if Flagsmith is down
- **Gate:** two browsers (normal + incognito) can show different CTAs. Reloading keeps the same one. A click adds a conversion in the results after refresh

### S4 — `npm run setup` (Sat 28 midday, about 2.5h)
- [x] `experiment.config.ts` (flag, variations, weights, metric, hypothesis)
- [x] `scripts/setup.ts`: check the warehouse, then create the flag, options, metric and experiment. **Prints a plan and asks y/N before changing anything**. Safe to run twice
- **Gate:** run against a clean environment, and the experiment appears in the dashboard. Running it again doesn't duplicate anything

### S5 — `npm run doctor` (Sat 28 afternoon, about 3h)
- [x] The four checks, using the results/exposures API (parser built from `fixtures/`)
- [x] Plain-English verdict: "Not enough data: the interval spans zero" / "Variant is winning with X% probability"
- **Gate:** doctor shows ❌ on a deliberately broken run (random ID per request) and ✅ on the healthy one

### S6 — Traffic + the real experiment (Sat 28 evening)
- [x] `scripts/traffic.ts`: about 500–1000 sessions with a stable ID per simulated user. Conversion rates are set in the script, and the README says so openly
- [x] Start the final experiment run early, then refresh results
- **Gate:** the doctor verdict and dashboard results agree, with screenshots saved

### S7 — README + fresh-clone test (Sat 28 night, about 2h)
- [x] README: what it is, a 3-command quickstart, env vars, how Flagsmith is used, architecture diagram, results, limitations
- [x] **Fresh-clone test:** clone into `/tmp`, follow the README exactly, fix anything that breaks
- [x] Push to GitHub
- **Gate:** the fresh clone reaches a working app plus `doctor` with no manual fixes

### S8 — Video + submit (Sun 29, before 14:00 IST)
- [ ] Script: 15s problem → 1.5–2 min working demo (compose up → setup approve → app → traffic → doctor → dashboard) → 15s Flagsmith recap
- [ ] Record (OBS), upload (YouTube unlisted)
- [ ] Submit on wemakedevs.org with **both Track 03 and Track 01** selected
- **Gate:** submission confirmation screenshot

---

## P1 — Production path 1: ingestion server + ClickHouse (branch `feature/production-clickhouse`, timebox ~2h)
How it works, from Flagsmith's code at v2.295.2 (see FACTS.md):
- The `flagsmith` warehouse type reads from the ClickHouse at the API setting `EXPERIMENTATION_CLICKHOUSE_URL`.
- Its status goes created → pending_connection → **connected automatically once ClickHouse has ≥1 event**.
- The ingestion server (`flagsmith/events-ingestion-api`, `SINK=clickhouse`) writes the SDK events into that ClickHouse.
- [x] Compose profile `clickhouse`: ClickHouse 25.8 (the version in ingestion-server's CI) + `events` table from Flagsmith's `events.sql` + read-only Postgres role + ingestion server
- [x] `EXPERIMENTATION_CLICKHOUSE_URL` passed to the Flagsmith API and task processor (empty = off)
- [x] `bootstrap` with `EXPERIMENT_WAREHOUSE=clickhouse`: create or reuse the `flagsmith`-type connection; send one check event through the ingestion server so it connects
- [x] App `FLAGSMITH_EVENTS_URL=http://localhost:8080/`; doctor labels the warehouse
- **Gate:** wiped instance + `--profile clickhouse` → bootstrap → setup → traffic → doctor all ✔, events counted in ClickHouse (`SELECT count() FROM flagsmith_exp.events`), and the default (no profile) path still passes 36/36
- **If stuck at the 45-min checkpoint or the 2h timebox:** stop, keep the README docs, and leave `main` untouched

## P2 — Production path 2: ingestion → Kafka → warehouse delivery → your own Postgres (branch `feature/production-kafka`, timebox ~2.5h)
Verified before coding (Flagsmith v2.295.2 source, docs, and repos; see FACTS.md):
- The `is_disallowed_host` guard applies only on SaaS.
- Customer Postgres connection: `{host, port, database, schema, username, sslmode}` + `{password}`.
- The table and user come from Flagsmith's own setup SQL.
- Delivery reads the `experimentation_delivery_connections` view.
- [x] Compose profile `kafka`: Kafka (KRaft, single node) + topic-creation job + ingestion server (`SINK=kafka`) + warehouse-delivery + a "customer" Postgres warehouse with the official setup SQL; least-privilege DB roles
- [x] `bootstrap` with `EXPERIMENT_WAREHOUSE=external-postgres`: create or reuse the Postgres connection from `WAREHOUSE_DB_*` settings and test it (connected = table + permissions verified)
- [x] Integration test `TEST_WAREHOUSE=external-postgres` + checks that the customer warehouse holds every exposure and the Postgres fallback holds none
- **Gate:** fresh instance + `--profile kafka` → bootstrap → setup → traffic → doctor all ✔, and events counted in the customer Postgres. Local 36/36 and ClickHouse 38/38 still pass.
- **If stuck at a 45-min checkpoint** (e.g. events not reaching the warehouse): stop, keep docs, leave P1 untouched

## Parking lot (only if everything above is done)
- Track 04: package setup + doctor as a Flagsmith Agent Skill
- `npx create-flagsmith-experiment` scaffolder
- Guardrail metric
- Log annotator (tag logs with the variation)

## Log
| When | Sprint | Gate result / notes |
|---|---|---|
| 2026-11-27 | Plan | FACTS.md + PLAN.md written. Docker 29.2 OK, 22 GB free |
| 2026-11-27 | S0 ✅ | npm install OK (@flagsmith/nodejs 9.5.0, tsx, ts5); `npm run typecheck` passes |
| 2026-11-27 | S1 ✅ | Flagsmith 2.295.2 pinned. `npm run bootstrap` works on a wiped instance (`down -v`) and reruns cleanly. Gate: warehouse-connections lists the `flagsmith` connection (status created → pending_connection) |
| 2026-11-27 | S2 ✅ | Fresh instance → flag + metric + experiment via REST → 400 SDK identities. Gate: results `control n=200 conv=34`, `variant n=200 conv=75`, lift +121%, CI [0.42, 1.99], chance_to_win 0.9987. Fixed: warehouse must be `postgres`+`{source:flagsmith_database}`. Found an SDK/server trailing-slash mismatch on events and worked around it |
| 2026-11-27 | S3 ✅ | 8 cookie jars → 5 control / 3 outcome, each sticky on reload. 3 clicks → results `control n=7 conv=1`, `outcome n=3 conv=2` (2 extra control exposures were readiness curls). `/api/convert` without a cookie → 400. If Flagsmith is down → control + fallback badge. After review fixes: users outside the rollout and disabled flags get control, `/api/convert` returns 503 on failure, the button shows errors, no ids are minted for HEAD/prefetch, and the badge is opt-in in production. Pausing the experiment = kill switch (verified). One commit for S3 (its items only work together) |
| 2026-11-27 | S4 ✅ | Wiped instance → bootstrap → `setup`: 'n' = nothing changed, 'y' = 5 steps (flag, variation, metric, experiment, start). Rerun → 'Nothing to do'. Dashboard link → 200. Review fixes: compares a running experiment with the config (warns, exit 2), replaces stale drafts, doesn't add variations to a locked flag, validates weights and rollout |
| 2026-11-27 | S5 ✅ | Healthy: 600 HTTP visitors → doctor all ✔ (control 287/36, outcome 315/44, SRM p=0.25). Verdict "No winner yet: +11.4%, interval −34% to +57%, need ~8.8k more per arm". Broken (`DEMO_BUG_UNSTABLE_ID=true`): ✘ "a new id was issued 4×", exit 1. Review fixes: probe evaluates without exposure (`x-experiment-probe` → getIdentityFlags), stale/failed refresh warnings, traffic input checks. `traffic.ts` (S6 item) pulled forward because doctor needed real traffic |
| 2026-11-27 | S6 ✅ | Fresh instance → bootstrap → setup → 3000 HTTP visitors (10% vs 14% click). Flagsmith: control 1506/137 (9.1%), outcome 1494/199 (13.3%), lift +46.4%, CI [16.3%, 76.5%], >99% win, SRM p=0.83. Doctor verdict and dashboard agree (docs/dashboard-experiment.png). Probe check: 10+ probe visits added 0 exposures (+1 came from a manual curl). Found and fixed Tailwind not loading (turbopack loader rule) via screenshots |
| 2026-11-27 | S7 ✅ | Fresh `git clone` into a temp dir, README followed exactly: cp .env.example → compose up → npm install (10 s) → bootstrap → setup (y) → npm run dev → traffic → doctor all ✔, no errors in the dev log. README written during S6 (combined commit). Review fixes: traffic reads .env, default 3000 visitors, Node 20.9+, Tailwind deps moved to dependencies. **Push to GitHub waits for the user** (outward-facing) |
| 2026-11-27 | Polish ✅ | User asked for a full review, then polish. Added `npm test` (10 unit tests for stats) + `npm run test:integration` (34 end-to-end checks in an isolated temp copy, Linux + macOS). Removed the S2 spike + unused code. Found and fixed: the app never declared `@flagsmith/nodejs` (it worked only through npm hoisting). Split doctor into one function per check; shared term colours; one `controlAssignment()`. Event-name lookalike matching now keeps digits (intended). Integration 34/34 on the polished code |
| 2026-11-28 | P1 ✅ | Path 1 built in about 1.5h (inside the 2h timebox). Found in Flagsmith v2.295.2 source: the `flagsmith` warehouse = ClickHouse at `EXPERIMENTATION_CLICKHOUSE_URL`, connected after ≥1 event. Manual gate: 2,000 exposures + 246 clicks in ClickHouse, 0 in the Postgres fallback, doctor ✔. Repeatable: `TEST_WAREHOUSE=clickhouse npm run test:integration` 38/38, local 36/36. Review fixes: no deletions, errored ClickHouse warehouse recoverable, keys saved immediately, up-front setting checks |
| 2026-11-28 | P2 ✅ | Path 2 built in about 1.5h. Verified first: the SaaS-only host guard, the Postgres connection fields, Flagsmith's own setup SQL, the delivery view. Manual gate: 2,000 exposures + 256 clicks in your Postgres via Kafka + warehouse delivery, 0 in the fallback, doctor ✔. Found and fixed a role-job race ("tuple concurrently updated"). Review fixes: re-running bootstrap repairs a wrong WAREHOUSE_DB_* (host excepted: a Flagsmith rule), correct profile hints, the check event is sent only once. Integration: local 36/36, ClickHouse 38/38, external Postgres 40/40 |
| 2026-11-28 | P2b ✅ | Path 2 into your own ClickHouse (profile `kafka-clickhouse`, mode `external-clickhouse`). Testing found that Flagsmith's documented ClickHouse grants aren't enough (delivery's `input()` needs CREATE TEMPORARY TABLE), so the extra grant is added and documented. Also fixed: check-event timing for connections that come back connected at once. Manual gate: 2,000 exposures + 246 clicks in your ClickHouse, 0 in the fallback, doctor ✔ |
| 2026-11-28 | P3 ✅ | Managed services: every connection in docker-compose.yml reads its address from .env (Flagsmith DB, Kafka incl. `KAFKA_AUTH=scram` for MSK, path 1 ClickHouse, both warehouses), `LOCAL_*=0` skips each bundled container (compose `scale: 0` + `required: false`), and `warehouse-setup-postgres` / `warehouse-setup-clickhouse` prepare an empty managed warehouse with the same SQL as the stand-ins (now idempotent, user/schema configurable). New `TEST_INFRA=managed`: stand-in "managed" services under other hostnames, database names, users and schema, no bundled container running. Results: managed local 37/37, clickhouse 39/39, external-postgres 42/42, external-clickhouse 42/42; bundled 36/38/40/40 unchanged. Found: an overlay compose file resolves relative paths from the project dir. Not tested: real AWS, SCRAM |
| 2026-11-28 | P3b ✅ | Presentation pass (judging guide: "sane defaults"): `docker-compose.yml` back to the default only (81 lines: Flagsmith + Postgres); every pipeline moved to `docker-compose.production.yml`, opted into with `COMPOSE_FILE` in .env. Production docs moved to `docs/PRODUCTION.md`; README 236 lines with a short production section. Integration after the split: bundled 36/38/40/40, managed 37/39/42/42 |
| 2026-11-29 | Fixes ✅ | Review items: doctor gives no verdict for a "lower is better" metric (unverified how Flagsmith orients chance_to_win there); setup rejects zero variations and flags metric aggregation/direction drift; proxy skips Chrome `Sec-Purpose: prefetch`; PLAN/FACTS tidied. **Correction:** the S2 "trailing-slash" finding was wrong. Tested: `/api/v1/events` works with and without the slash; the real gotcha is the Node SDK's events URL defaulting to Flagsmith Cloud, and `eventsApiUrl = apiUrl` doubling `v1` (405). The kit now uses `…/api/` instead of the `?_=` workaround |

