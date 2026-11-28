# Flagsmith Experiment Kit

**A/B testing on self-hosted Flagsmith, wired correctly, with a doctor that tells you when it isn't.**

Clone it, run a few commands, and you have:

- **Self-hosted Flagsmith** (open source, Docker) with Experimentation turned on and events stored in its own Postgres. No ClickHouse, Kafka or cloud account needed.
- **A Next.js 16 app** running a real experiment: a multivariate flag picks the pricing-page button copy, exposures are recorded on the server, and clicks are tracked as conversions.
- **`npm run setup`** turns one config file into a flag, its variations, a metric and a running experiment. It shows the plan and asks before changing anything.
- **`npm run doctor`** checks for the four wiring mistakes that silently invalidate A/B tests, then explains the result in plain English: winner, no winner yet, or how many more users you need.
- **`npm run traffic`** sends simulated visitors through the real app, so you can watch the whole loop in minutes.

> Built for [Toggle Wars](https://www.wemakedevs.org/hackathons/flagsmith), the Flagsmith Experimentation Hackathon.
> Tracks: **03 Build on Open Source Flagsmith** and **01 Test Something Real**.

| Control: "Start free trial" | Variation `outcome`: "Start building in 2 minutes" |
|---|---|
| ![control](docs/app-control.png) | ![outcome](docs/app-outcome.png) |

---

## Quickstart

Requirements: Docker with Compose **2.20+** (`docker compose version`), Node 20.9+.

```bash
git clone https://github.com/vikaskumarsardar/flagsmith-experiment-kit.git && cd flagsmith-experiment-kit
cp .env.example .env          # change the secrets at the top for anything beyond your laptop
docker compose up -d          # self-hosted Flagsmith on http://localhost:8000 (first start takes ~1 min)
npm install
npm run bootstrap             # admin, org, project, environment, API keys, warehouse → written to .env
npm run setup                 # creates + starts the experiment from experiment.config.ts (asks y/N)
npm run dev                   # the demo app on http://localhost:3000
```

In a second terminal:

```bash
npm run traffic               # 3,000 simulated visitors through the real app (~40 s)
npm run doctor                # is it wired right? who's winning? (wait ~5 s after traffic)
```

**What success looks like:** `doctor` shows ✔ on every check and a verdict such as
*"outcome" beats control: +46.4% signup clicks (95% interval +16.3% to +76.5%, 99.9% chance to win)*.
Simulated clicks are random, so your numbers will differ. With fewer visitors (`-- --visitors 600`), expect *"No winner yet"*: that's doctor being honest about a small sample.
Log into the dashboard at http://localhost:8000 (email `ADMIN_EMAIL`, password `ADMIN_PASSWORD` from `.env`) and open **Experiments** to see the same numbers.

> Flagsmith lets you refresh experiment results **once every 5 minutes**. If doctor says results are stale, it tells you when to run it again.

---

## The experiment

| | |
|---|---|
| **Question** | Does naming the *outcome* get more signups than naming the *action*? |
| **Flag** | `pricing_cta` (multivariate) |
| **Control** | "Start free trial" |
| **Variation `outcome`** | "Start building in 2 minutes" (50% of users) |
| **Metric** | `signup_clicked`, counted once per user (*occurrence*), higher is better |

Everything about it lives in [`experiment.config.ts`](experiment.config.ts). Change the copy, weights, rollout or metric there, then run `npm run setup`.

### Result

3,000 simulated visitors through the real app (`npm run traffic -- --visitors 3000`), with click probabilities set to 10% for control and 14% for `outcome`. As measured by self-hosted Flagsmith:

| Variant | Users | Clicked | Rate | Lift vs control | 95% credible interval | Chance to win |
|---|---|---|---|---|---|---|
| Control: "Start free trial" | 1,506 | 137 | 9.1% | baseline | | < 1% |
| `outcome`: "Start building in 2 minutes" | 1,494 | 199 | 13.3% | **+46.4%** | +16.3% to +76.5% | **> 99%** |

**Verdict:** ship `outcome`. The whole interval is above zero, and the split is 50/50 as configured (sample-ratio-mismatch p = 0.83).
Flagsmith's lift estimate (+46%) is close to the true effect built into the simulation (+40%), and the interval contains it, which is a useful sanity check of the whole pipeline. *The traffic is simulated (see [Limitations](#limitations)), so this demonstrates the tooling and doesn't claim anything about real users.*

![Flagsmith experiment dashboard](docs/dashboard-experiment.png)

---

## How Flagsmith is used

Flagsmith does the actual work here. Remove it and nothing in the experiment happens.

| Step | Flagsmith feature | Where |
|---|---|---|
| Decide which copy a visitor sees | Multivariate flag + `getExperimentFlag(flag, visitorId)` (Node SDK), deterministic per visitor | [`app/lib/flagsmith.ts`](app/lib/flagsmith.ts) |
| Record that they saw it | Exposure event, sent automatically by `getExperimentFlag` | same |
| Record the conversion | `trackEvent('signup_clicked', { identifier })` with the **same** id | [`app/app/api/convert/route.ts`](app/app/api/convert/route.ts) |
| Store events | Experimentation warehouse: "Flagsmith database" (Postgres) | [`scripts/src/bootstrap.ts`](scripts/src/bootstrap.ts) |
| Create flag, variations, metric, experiment; start it | Admin REST API | [`scripts/src/setup.ts`](scripts/src/setup.ts) |
| Results: lift, credible interval, chance to win | Experiment results API | [`scripts/src/doctor.ts`](scripts/src/doctor.ts) |
| Kill switch | Pause the experiment → everyone gets control | dashboard / `experiments/<id>/pause/` |

```mermaid
flowchart LR
  B[Browser] -->|GET /| P[proxy.ts<br/>stable fs_uid cookie]
  P --> R[page.tsx<br/>server render]
  R -->|getExperimentFlag| F[(Self-hosted<br/>Flagsmith)]
  F -->|variant + exposure| R
  B -->|click → POST /api/convert| C[route.ts]
  C -->|trackEvent signup_clicked| F
  F --> W[(Postgres<br/>event warehouse)]
  D[npm run doctor] -->|results API + app probe| F
  D -.->|5 visits, same cookie| B
```

**Why server-side?** The variant is chosen while the page renders, so there's no flicker, no client key in the browser, and one place handles the self-hosting quirks below.

---

## `npm run doctor`

```
Flagsmith experiment doctor: Pricing CTA copy
  flag pricing_cta · metric signup_clicked · results as of 6:14:54 pm

  ✔ Events are stored                            warehouse "Flagsmith database" connected
  ✔ Flag is multivariate from the start          pricing_cta: 1 variation(s) + control
  ✔ Experiment is running                        #1 "Pricing CTA copy" is running
  ✔ Exposures are recorded                       control 1506 · outcome 1494
  ✔ Both sides get traffic, in the right ratio   split 50% / 50%, as configured (SRM p=0.83)
  ✔ Conversions are recorded                     control 137/1506 (9.1%) · outcome 199/1494 (13.3%)
  ✔ Visitors keep the same id and variant        5 visits with one cookie → always "control"

  Verdict: "outcome" beats control: +46.4% signup clicks (95% interval +16.3% to +76.5%,
           99.9% chance to win). Safe to ship "outcome".
```

With the bug switched on (`DEMO_BUG_UNSTABLE_ID=true`):

```
  ✘ Visitors keep the same id and variant        5 visits with one cookie → control, control, control,
                                                 control, control; a new id was issued 4×
      → reuse the visitor id from the cookie; a fresh random id per request reassigns users every visit

  Verdict: Fix the ✘ checks first. These results can't be trusted yet.
```

| Mistake | How doctor catches it |
|---|---|
| **Unstable visitor id**: a new random id per request reshuffles people | Probes the running app: 5 visits with one cookie must give the same id and variant |
| **Exposures on one side only**, or a skewed split | Zero-exposure check plus a sample-ratio-mismatch χ² test against the configured weights |
| **Exposures rise, conversions stay flat**: the event isn't firing | Flags 0 conversions after 30+ exposures. Also catches case and punctuation mismatches (`SignupClicked` vs `signup_clicked`) against the event names Flagsmith has received |
| **Boolean flag converted late** | The flag must be `MULTIVARIATE` |

Then it reads Flagsmith's Bayesian results and gives a verdict it can defend: a variation only "wins" when the 95% credible interval is above zero. If not, it tells you roughly how many more users you need. `--json` gives machine-readable output, and the exit code is 1 when a check fails, so it can run in CI.

**See it catch a bug:** start the app with `DEMO_BUG_UNSTABLE_ID=true npm run dev`. That re-creates the "new id every request" mistake, and doctor marks the identity check ✘.

The identity probe sends an `x-experiment-probe: 1` header. The app then evaluates the flag with `getIdentityFlags`, which records no exposure, so running doctor never adds fake users to your test.

---

## Self-hosting gotchas this kit handles for you

These came up while building it, and the kit works around them:

1. **The "Flagsmith database" warehouse** is a `postgres` connection whose config is exactly `{"source": "flagsmith_database"}`. A `warehouse_type: "flagsmith"` connection never connects on self-hosted, and `/api/v1/events/` answers *"This environment does not store events in Flagsmith."* `bootstrap` creates the right one.
2. **The events URL needs a trailing slash.** The JS and Node SDKs post to `${eventsApiUrl}v1/events`, but self-hosted Flagsmith (2.295.2) only routes `/api/v1/events/`, so every event gets a 404. **The SDK logs and drops failures silently.** The kit sets `eventsApiUrl` to `…/api/v1/events/?_=`, which pushes the SDK's suffix into a harmless query string ([`shared/self-hosted.ts`](shared/self-hosted.ts)).
3. **Kill switch during a test:** turning the flag off in the environment doesn't change what enrolled users see while an experiment runs. **Pause the experiment** instead.
4. **SDK users outside the rollout are still bucketed into a variant.** Check `flag.experiment.inExperiment` and render control when it's false.

---

## Going to production

The kit runs everything locally with zero extra infrastructure. The same app, `setup` and `doctor` also work against a production Flagsmith. Only the event pipeline differs.

| | Local (this kit's default) | Production |
|---|---|---|
| Where SDK events go | Flagsmith's own API → its Postgres ("Flagsmith database" warehouse) | Flagsmith's **ingestion server** → your warehouse |
| Extra services | none | see the two paths below |
| App setting | `FLAGSMITH_EVENTS_URL` empty | `FLAGSMITH_EVENTS_URL=<ingestion server base URL>` |

Flagsmith publishes the production pieces as open-source services (BSD-3) with ready-made images on Docker Hub:

- **Ingestion server**: [`flagsmith/events-ingestion-api`](https://hub.docker.com/r/flagsmith/events-ingestion-api) ([source](https://github.com/Flagsmith/ingestion-server)). It receives SDK events at `POST /v1/events` and reads environment keys from Flagsmith's Postgres through a read-only role.
- **Warehouse delivery**: [`flagsmith/warehouse-delivery`](https://hub.docker.com/r/flagsmith/warehouse-delivery) ([source](https://github.com/Flagsmith/warehouse-delivery)). It moves events from Kafka into your own warehouse (Postgres, ClickHouse, Databricks).

Two ways to wire them:
1. **ClickHouse, no Kafka (built into this kit):** SDK → ingestion server (`SINK=clickhouse`) → ClickHouse. See [Path 1 below](#path-1-ingestion-server--clickhouse-built-in).
2. **Bring your own warehouse (built into this kit for Postgres and ClickHouse):** SDK → ingestion server (`SINK=kafka`) → Kafka → warehouse delivery → your Postgres / ClickHouse / Databricks. See [Path 2 below](#path-2-kafka--warehouse-delivery--your-own-postgres-built-in).

### Path 1: ingestion server + ClickHouse (built in)

This is how Flagsmith Cloud stores experiment events, reproduced on self-hosted Flagsmith. The `flagsmith` warehouse type reads from the ClickHouse named in the API setting `EXPERIMENTATION_CLICKHOUSE_URL`. Flagsmith's ingestion server writes SDK events into that same ClickHouse. The connection switches to *connected* once ClickHouse has received its first event, and `bootstrap` sends one check event to make that happen.

Start from a fresh instance (`docker compose down -v` if you already ran the local setup) and add to `.env`. Use URL-safe passwords such as `openssl rand -hex 16`, because they go inside connection URLs:

```bash
CLICKHOUSE_PASSWORD=<random>
INGESTION_DB_PASSWORD=<random>
EXPERIMENTATION_CLICKHOUSE_URL=clickhouse://flagsmith:<CLICKHOUSE_PASSWORD>@clickhouse:9000/flagsmith_exp
EXPERIMENT_WAREHOUSE=clickhouse
FLAGSMITH_EVENTS_URL=http://localhost:8080/
```

Then:

```bash
docker compose --profile clickhouse up -d   # adds ClickHouse 25.8, the events table, a read-only Postgres role, and the ingestion server on :8080
npm run bootstrap                           # creates the ClickHouse warehouse and sends a check event → connected
npm run setup && npm run dev                # same as before
npm run traffic && npm run doctor           # doctor: "Flagsmith (ClickHouse) connected (ClickHouse via ingestion server)"
```

Pieces this adds: [`clickhouse/init/01-events.sql`](clickhouse/init/01-events.sql) (the `events` table, copied from Flagsmith's own schema), [`clickhouse/ingestion-role.sql`](clickhouse/ingestion-role.sql) (the read-only role from the ingestion server's README), and the `clickhouse`, `ingestion-role` and `ingestion` services in `docker-compose.yml`. Without `--profile clickhouse` none of them start.

Check where events went:
```bash
docker compose exec clickhouse clickhouse-client --user flagsmith --password "$CLICKHOUSE_PASSWORD" \
  --query "SELECT event, count() FROM flagsmith_exp.events GROUP BY event"
```

Tested: `TEST_WAREHOUSE=clickhouse npm run test:integration` runs every integration check on this pipeline. It also verifies that ClickHouse holds every exposure and that nothing reaches the Postgres fallback.

To point the kit at a production Flagsmith:
- Set `FLAGSMITH_API_URL`, `FLAGSMITH_EVENTS_URL` and real secrets in `.env`, and set `SHOW_EXPERIMENT_BADGE=false`.
- Connect the warehouse in Flagsmith (Environment Settings → Warehouse). **`npm run bootstrap` reuses any warehouse that is already connected** and only creates the local one when there is none.
- `npm run setup` and `npm run doctor` then work unchanged. Doctor reports whichever warehouse is connected.

### Path 2: Kafka + warehouse delivery → your own Postgres (built in)

Events land in **a database you own**, and Flagsmith computes results by querying it there. The pipeline is SDK → ingestion server (`SINK=kafka`) → Kafka → **warehouse delivery** → `flagsmith_exp.events` in your Postgres. For the demo, the kit runs a stand-in "your Postgres" (`warehouse-db`), created with Flagsmith's own setup SQL from its [PostgreSQL docs](https://docs.flagsmith.com/experimentation/connect-postgresql).

Start from a fresh instance and add to `.env` (URL-safe passwords, e.g. `openssl rand -hex 16`):

```bash
INGESTION_DB_PASSWORD=<random>
DELIVERY_DB_PASSWORD=<random>
WAREHOUSE_ADMIN_PASSWORD=<random>
WAREHOUSE_DB_PASSWORD=<random>
EXPERIMENT_WAREHOUSE=external-postgres
FLAGSMITH_EVENTS_URL=http://localhost:8080/
```

Then:

```bash
docker compose --profile kafka up -d   # Kafka (KRaft) + topics, ingestion server, warehouse delivery, the stand-in warehouse, least-privilege DB roles
npm run bootstrap                      # creates the Postgres warehouse connection; Flagsmith verifies the table and permissions → connected
npm run setup && npm run dev
npm run traffic && npm run doctor      # doctor: "Your Postgres warehouse connected (your Postgres via Kafka)"
```

**Using your real database instead** (RDS, Aurora, Cloud SQL…): see [Managed services](#managed-services-rds--aurora-msk-clickhouse-cloud) below. In short: set `WAREHOUSE_DB_*` and `LOCAL_WAREHOUSE=0`, then `docker compose run --rm warehouse-setup-postgres` creates Flagsmith's table, user and grants in it. After fixing a wrong setting, re-run `npm run bootstrap` and it updates the connection. The **host** can't be changed (a Flagsmith rule), so for a wrong host remove the connection in the dashboard first.

Check where events went:
```bash
docker compose exec warehouse-db psql -U postgres -d warehouse \
  -c "SELECT event, count(*) FROM flagsmith_exp.events GROUP BY event"
```

Tested: `TEST_WAREHOUSE=external-postgres npm run test:integration` runs every integration check on this pipeline. It also verifies that your warehouse holds every exposure and that nothing reaches Flagsmith's own fallback table.

#### Path 2 with your own ClickHouse

The same Kafka pipeline, delivering into a ClickHouse you own (a `clickhouse` warehouse connection). That's different from Path 1, where ClickHouse is Flagsmith's own event store. The stand-in `warehouse-clickhouse` uses the same `events` table as Path 1 plus Flagsmith's documented user and grants.

```bash
# .env (URL-safe passwords)
INGESTION_DB_PASSWORD=<random>
DELIVERY_DB_PASSWORD=<random>
WAREHOUSE_CH_ADMIN_PASSWORD=<random>
WAREHOUSE_CH_PASSWORD=<random>
EXPERIMENT_WAREHOUSE=external-clickhouse
FLAGSMITH_EVENTS_URL=http://localhost:8080/
```
```bash
docker compose --profile kafka-clickhouse up -d
npm run bootstrap        # connection verified, then one check event goes all the way into your ClickHouse
npm run setup && npm run dev && npm run traffic && npm run doctor
```

**Using your real ClickHouse** (ClickHouse Cloud or your own cluster): set `WAREHOUSE_CH_*` and `LOCAL_WAREHOUSE=0`, then `docker compose run --rm warehouse-setup-clickhouse` creates the table, user and grants ([Managed services](#managed-services-rds--aurora-msk-clickhouse-cloud) below). If you set it up by hand from Flagsmith's [ClickHouse docs](https://docs.flagsmith.com/experimentation/connect-clickhouse), **also grant `CREATE TEMPORARY TABLE ON *.*`**. Warehouse delivery inserts with ClickHouse's `input()` table function, which needs that privilege, and Flagsmith's documented grants don't include it. Without it every delivery fails with `ACCESS_DENIED (code 497)`. We found this while testing; see [`kafka/warehouse-clickhouse-init/02-flagsmith-user.sh`](kafka/warehouse-clickhouse-init/02-flagsmith-user.sh).

Tested: `TEST_WAREHOUSE=external-clickhouse npm run test:integration`.

**Other warehouses:** Flagsmith's warehouse delivery (0.5.0) also writes to **Databricks**, which works with this same pipeline if you connect it in the dashboard, but needs a Databricks account, so the kit doesn't test it. **Snowflake** appears in Flagsmith's API but has no delivery support or docs yet, so it can't receive events today.

*Pick one profile at a time: all pipelines publish the ingestion server on port 8080.*

### Managed services (RDS / Aurora, MSK, ClickHouse Cloud)

Nothing in the compose file is tied to a bundled container. Every connection reads its address from `.env`, and each bundled container has a `LOCAL_*` switch: set it to `0` and that container no longer starts. Defaults are the bundled containers, so leaving these unset changes nothing.

| You bring | Set in `.env` | Then |
|---|---|---|
| **Flagsmith's own database** (RDS / Aurora PostgreSQL) | `FLAGSMITH_DB_HOST`, `FLAGSMITH_DB_PORT`, `FLAGSMITH_DB_NAME`, `FLAGSMITH_DB_USER`, `POSTGRES_PASSWORD`, `FLAGSMITH_DB_SSLMODE=require`, `LOCAL_POSTGRES=0` | `migrate-db` creates Flagsmith's tables; the role jobs add the ingestion and delivery roles. The user needs `CREATEROLE` (the RDS master user has it) |
| **Kafka** (Amazon MSK) | `KAFKA_BOOTSTRAP_SERVERS`, `KAFKA_AUTH=scram`, `KAFKA_USERNAME`, `KAFKA_PASSWORD`, `KAFKA_REPLICATION_FACTOR=3`, `LOCAL_KAFKA=0` | `kafka-topics` creates the three topics on your cluster. `scram` is SASL/SCRAM-SHA-512 over TLS, which MSK serves on port 9096 (per Flagsmith's ingestion-server README) |
| **Path 1 ClickHouse** (ClickHouse Cloud) | `INGESTION_CLICKHOUSE_URL` (its HTTP interface, as `http://<host>:8123` in the bundled setup), `INGESTION_CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `EXPERIMENTATION_CLICKHOUSE_URL`, `LOCAL_CLICKHOUSE=0` | Run [`clickhouse/init/01-events.sql`](clickhouse/init/01-events.sql) on it once (any ClickHouse client or the Cloud SQL console) |
| **Path 2 Postgres warehouse** (RDS / Aurora) | `WAREHOUSE_DB_*`, `WAREHOUSE_DB_ADMIN_USER`, `WAREHOUSE_ADMIN_PASSWORD`, `LOCAL_WAREHOUSE=0` | `docker compose run --rm warehouse-setup-postgres` |
| **Path 2 ClickHouse warehouse** (ClickHouse Cloud) | `WAREHOUSE_CH_*`, `WAREHOUSE_CH_ADMIN_USER`, `WAREHOUSE_CH_ADMIN_PASSWORD`, `WAREHOUSE_CH_NATIVE_PORT=9440`, `LOCAL_WAREHOUSE=0` | `docker compose run --rm warehouse-setup-clickhouse` |

The two `warehouse-setup-*` jobs run exactly the SQL the stand-in warehouses run on first start, so what you test locally is what you get in production. They're safe to re-run: a re-run only resets the user's password.

Example, Path 2 with every service managed:
```bash
# .env, on top of the Path 2 settings above
LOCAL_POSTGRES=0
FLAGSMITH_DB_HOST=flagsmith.xxxx.ap-south-1.rds.amazonaws.com
FLAGSMITH_DB_USER=flagsmith_admin
FLAGSMITH_DB_SSLMODE=require
LOCAL_KAFKA=0
KAFKA_BOOTSTRAP_SERVERS=b-1.xxxx.kafka.ap-south-1.amazonaws.com:9096,b-2.xxxx.kafka.ap-south-1.amazonaws.com:9096
KAFKA_AUTH=scram
KAFKA_USERNAME=flagsmith
KAFKA_PASSWORD=<from Secrets Manager>
KAFKA_REPLICATION_FACTOR=3
LOCAL_WAREHOUSE=0
WAREHOUSE_DB_HOST=analytics.xxxx.ap-south-1.rds.amazonaws.com
WAREHOUSE_DB_NAME=analytics
WAREHOUSE_DB_ADMIN_USER=analytics_admin
WAREHOUSE_DB_SSLMODE=require
```
```bash
docker compose run --rm warehouse-setup-postgres   # once: Flagsmith's table, user and grants in your warehouse
docker compose --profile kafka up -d               # now only Flagsmith, the ingestion server and warehouse delivery run here
npm run bootstrap && npm run setup                 # unchanged
```

Things to know:
- **Network:** the Flagsmith API and warehouse delivery both connect to the warehouse (the API reads results, delivery writes events), so its security group must allow both. The ingestion server and delivery also need Kafka and Flagsmith's database.
- **Passwords go inside connection URLs:** use URL-safe ones (`openssl rand -hex 16`) or percent-encode them.
- **Secrets:** everything is read from environment variables, so any secrets manager that injects them (ECS task secrets, Kubernetes secrets, Doppler…) works without changes.

Tested: `TEST_INFRA=managed TEST_WAREHOUSE=<mode> npm run test:integration` switches every bundled database, Kafka and warehouse container off and runs the whole suite against stand-in "managed" services under different hostnames, database names and users ([`scripts/test/managed-infra.yml`](scripts/test/managed-infra.yml)), with empty warehouses prepared by the setup jobs. **Not tested:** real AWS services, and `KAFKA_AUTH=scram` (it needs a SCRAM + TLS broker; the setting is passed straight to Flagsmith's images, which document it for MSK).

### What the kit leaves to you

The kit makes every piece swappable and tested. Running it at scale is still your platform's job:

| | The kit | Production |
|---|---|---|
| Kafka | single broker, replication 1 | 3+ brokers or MSK, `KAFKA_REPLICATION_FACTOR=3` |
| Hosting | Docker Compose on one machine | ECS / Kubernetes ([Flagsmith's Helm chart](https://github.com/Flagsmith/flagsmith-charts)); the same images and environment variables |
| Encryption | warehouse connections: `*_SSLMODE` / `WAREHOUSE_CH_SECURE`; Kafka: `KAFKA_AUTH=scram` (TLS) | the same, plus TLS in front of the Flagsmith API and ingestion server (load balancer) |
| Backups, monitoring | none | managed-database snapshots; alert on the ingestion server's `/health` and warehouse delivery's logs |
| `DJANGO_ALLOWED_HOSTS` | `*` | your domain |

**Why the events-URL workaround exists:** the SDKs are built for the ingestion server, whose endpoint is `/v1/events` with no trailing slash. Flagsmith's API has a separate fallback endpoint for the "Flagsmith database" mode at `/api/v1/events/`, with a slash. The kit's default `eventsApiUrl` bridges the two (see `shared/self-hosted.ts`). With a real ingestion server you don't need it, and `FLAGSMITH_EVENTS_URL` bypasses it.

## Configuration

| Variable | Set by | Purpose |
|---|---|---|
| `POSTGRES_PASSWORD`, `DJANGO_SECRET_KEY`, `WAREHOUSE_CREDENTIALS_SECRET` | you | Flagsmith secrets. Change them from the defaults |
| `ADMIN_EMAIL`, `ORGANISATION_NAME`, `PROJECT_NAME` | you | used by `bootstrap` |
| `FLAGSMITH_API_URL` | default | `http://localhost:8000/api/v1/` |
| `FLAGSMITH_EVENTS_URL` | production only | base URL of Flagsmith's ingestion server. Empty = events go to Flagsmith's own API |
| `FLAGSMITH_ORG_API_KEY` | bootstrap | admin API (setup, doctor) |
| `FLAGSMITH_ENVIRONMENT_KEY`, `FLAGSMITH_PROJECT_ID` | bootstrap | which environment/project |
| `FLAGSMITH_SERVER_KEY` | bootstrap | server-side SDK key (never sent to the browser) |
| `ADMIN_PASSWORD` | bootstrap | dashboard login |
| `SHOW_EXPERIMENT_BADGE` | you | 🧪 overlay showing the visitor's variant. On by default in `npm run dev`, opt-in (`true`) for `next start`; `false` hides it |
| `APP_URL` | optional | where `traffic` and `doctor` find the app (default `http://localhost:3000`). Can go in `.env` |

## Tests

```bash
npm test                    # unit tests for the statistics (SRM χ², sample size): about 1 s
npm run test:integration    # end-to-end, about 8 min (waits once for Flagsmith's 5-minute results refresh)
TEST_WAREHOUSE=clickhouse npm run test:integration          # the same checks on Path 1 (ingestion server → ClickHouse)
TEST_WAREHOUSE=external-postgres npm run test:integration   # the same checks on Path 2 (Kafka → warehouse delivery → your Postgres)
TEST_WAREHOUSE=external-clickhouse npm run test:integration # Path 2 into your own ClickHouse
TEST_INFRA=managed TEST_WAREHOUSE=external-postgres npm run test:integration  # any mode, with every bundled database,
                                                            # Kafka and warehouse container off (Managed services)
```

Latest results: local 36/36, Path 1 38/38, Path 2 Postgres 40/40, Path 2 ClickHouse 40/40; on managed services 37/37, 39/39, 42/42, 42/42.

The integration test copies the repo into a temporary folder and runs the whole kit under its own Docker Compose project, so it never touches your stack's data. Stop your stack first (`docker compose stop`), because it needs port 8000. The test's app runs on port 3100, so your own `npm run dev` can keep running. Works on Linux and macOS.
It covers 36 checks:
- fresh install → bootstrap → setup → production build
- running bootstrap and setup again
- sticky variants, cookie and HEAD handling, `/api/convert` rules
- 1,000 visitors → doctor all ✔, **exposures in Flagsmith equal real page visits exactly** (so doctor's probes add none)
- doctor catching the unstable-id bug
- `FLAGSMITH_EVENTS_URL` being honoured
- the pause kill switch
- Flagsmith going down (the app falls back to control) and recovering
- config drift and validation
- `npm run dev`

## Project layout

```
docker-compose.yml        self-hosted Flagsmith (pinned 2.295.2, Experimentation on)
experiment.config.ts      the experiment: flag, copy, weights, metric
app/                      Next.js 16 demo app (proxy.ts, page.tsx, api/convert)
scripts/src/              bootstrap · setup · doctor · traffic (+ lib/: api client, stats, env)
scripts/test/             integration.sh: end-to-end test
shared/self-hosted.ts     events-URL workaround shared by app and scripts
fixtures/                 real API responses the scripts were built against
FACTS.md · PLAN.md        verified facts + build log from the hackathon
```

## Limitations

- `traffic` is **simulated**: click probabilities per variant are set in the script (default 10% vs 14%). The results show what Flagsmith measured from that traffic. They aren't a claim about real users.
- The "Flagsmith database" warehouse is meant for trying Experimentation. For production, connect a dedicated warehouse (ClickHouse, Postgres, Databricks, Snowflake).
- One experiment per kit. To test something else, edit `experiment.config.ts` with a **new flag name**.
- The SDK buffers events (flushed every 2 s here). Stopping the server can drop the last few.

## License

MIT
