# Going to production

← [Back to the README](../README.md). Everything on this page is **optional**: the kit's default (`docker compose up -d`) needs none of it.

**Turning it on.** The production pieces live in [`docker-compose.production.yml`](../docker-compose.production.yml), next to the default file. Add one line to `.env` and every `docker compose` command below sees both files:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.production.yml   # on Windows use ; instead of :
```

Every service in that file belongs to a profile (`clickhouse`, `kafka`, `kafka-clickhouse`, `warehouse-setup`), so the line alone starts nothing new.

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

## Path 1: ingestion server + ClickHouse (built in)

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

Pieces this adds: [`clickhouse/init/01-events.sql`](../clickhouse/init/01-events.sql) (the `events` table, copied from Flagsmith's own schema), [`clickhouse/ingestion-role.sql`](../clickhouse/ingestion-role.sql) (the read-only role from the ingestion server's README), and the `clickhouse`, `ingestion-role` and `ingestion` services in `docker-compose.production.yml`. Without `--profile clickhouse` none of them start.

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

## Path 2: Kafka + warehouse delivery → your own Postgres (built in)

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

### Path 2 with your own ClickHouse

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

**Using your real ClickHouse** (ClickHouse Cloud or your own cluster): set `WAREHOUSE_CH_*` and `LOCAL_WAREHOUSE=0`, then `docker compose run --rm warehouse-setup-clickhouse` creates the table, user and grants ([Managed services](#managed-services-rds--aurora-msk-clickhouse-cloud) below). If you set it up by hand from Flagsmith's [ClickHouse docs](https://docs.flagsmith.com/experimentation/connect-clickhouse), **also grant `CREATE TEMPORARY TABLE ON *.*`**. Warehouse delivery inserts with ClickHouse's `input()` table function, which needs that privilege, and Flagsmith's documented grants don't include it. Without it every delivery fails with `ACCESS_DENIED (code 497)`. We found this while testing; see [`kafka/warehouse-clickhouse-init/02-flagsmith-user.sh`](../kafka/warehouse-clickhouse-init/02-flagsmith-user.sh).

Tested: `TEST_WAREHOUSE=external-clickhouse npm run test:integration`.

**Other warehouses:** Flagsmith's warehouse delivery (0.5.0) also writes to **Databricks**, which works with this same pipeline if you connect it in the dashboard, but needs a Databricks account, so the kit doesn't test it. **Snowflake** appears in Flagsmith's API but has no delivery support or docs yet, so it can't receive events today.

*Pick one profile at a time: all pipelines publish the ingestion server on port 8080.*

## Managed services (RDS / Aurora, MSK, ClickHouse Cloud)

Nothing in the compose files is tied to a bundled container. Every connection reads its address from `.env`, and each bundled container has a `LOCAL_*` switch: set it to `0` and that container no longer starts. Defaults are the bundled containers, so leaving these unset changes nothing.

| You bring | Set in `.env` | Then |
|---|---|---|
| **Flagsmith's own database** (RDS / Aurora PostgreSQL) | `FLAGSMITH_DB_HOST`, `FLAGSMITH_DB_PORT`, `FLAGSMITH_DB_NAME`, `FLAGSMITH_DB_USER`, `POSTGRES_PASSWORD`, `FLAGSMITH_DB_SSLMODE=require`, `LOCAL_POSTGRES=0` | `migrate-db` creates Flagsmith's tables; the role jobs add the ingestion and delivery roles. The user needs `CREATEROLE` (the RDS master user has it) |
| **Kafka** (Amazon MSK) | `KAFKA_BOOTSTRAP_SERVERS`, `KAFKA_AUTH=scram`, `KAFKA_USERNAME`, `KAFKA_PASSWORD`, `KAFKA_REPLICATION_FACTOR=3`, `LOCAL_KAFKA=0` | `kafka-topics` creates the three topics on your cluster. `scram` is SASL/SCRAM-SHA-512 over TLS, which MSK serves on port 9096 (per Flagsmith's ingestion-server README) |
| **Path 1 ClickHouse** (ClickHouse Cloud) | `INGESTION_CLICKHOUSE_URL` (its HTTP interface, as `http://<host>:8123` in the bundled setup), `INGESTION_CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `EXPERIMENTATION_CLICKHOUSE_URL`, `LOCAL_CLICKHOUSE=0` | Run [`clickhouse/init/01-events.sql`](../clickhouse/init/01-events.sql) on it once (any ClickHouse client or the Cloud SQL console) |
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

Tested: `TEST_INFRA=managed TEST_WAREHOUSE=<mode> npm run test:integration` switches every bundled database, Kafka and warehouse container off and runs the whole suite against stand-in "managed" services under different hostnames, database names and users ([`scripts/test/managed-infra.yml`](../scripts/test/managed-infra.yml)), with empty warehouses prepared by the setup jobs. **Not tested:** real AWS services, and `KAFKA_AUTH=scram` (it needs a SCRAM + TLS broker; the setting is passed straight to Flagsmith's images, which document it for MSK).

## What the kit leaves to you

The kit makes every piece swappable and tested. Running it at scale is still your platform's job:

| | The kit | Production |
|---|---|---|
| Kafka | single broker, replication 1 | 3+ brokers or MSK, `KAFKA_REPLICATION_FACTOR=3` |
| Hosting | Docker Compose on one machine | ECS / Kubernetes ([Flagsmith's Helm chart](https://github.com/Flagsmith/flagsmith-charts)); the same images and environment variables |
| Encryption | warehouse connections: `*_SSLMODE` / `WAREHOUSE_CH_SECURE`; Kafka: `KAFKA_AUTH=scram` (TLS) | the same, plus TLS in front of the Flagsmith API and ingestion server (load balancer) |
| Backups, monitoring | none | managed-database snapshots; alert on the ingestion server's `/health` and warehouse delivery's logs |
| `DJANGO_ALLOWED_HOSTS` | `*` | your domain |

**Why the events-URL workaround exists:** the SDKs are built for the ingestion server, whose endpoint is `/v1/events` with no trailing slash. Flagsmith's API has a separate fallback endpoint for the "Flagsmith database" mode at `/api/v1/events/`, with a slash. The kit's default `eventsApiUrl` bridges the two (see `shared/self-hosted.ts`). With a real ingestion server you don't need it, and `FLAGSMITH_EVENTS_URL` bypasses it.

# Tests

Every mode above runs the full integration suite (see the README's Tests section for what it checks):

```bash
TEST_WAREHOUSE=clickhouse npm run test:integration           # Path 1
TEST_WAREHOUSE=external-postgres npm run test:integration    # Path 2 → your Postgres
TEST_WAREHOUSE=external-clickhouse npm run test:integration  # Path 2 → your ClickHouse
TEST_INFRA=managed TEST_WAREHOUSE=<mode> npm run test:integration   # any mode, every bundled container off
```

| Mode | Bundled containers | Managed services (`TEST_INFRA=managed`) |
|---|---|---|
| local | 36/36 | 37/37 |
| Path 1: ClickHouse | 38/38 | 39/39 |
| Path 2: your Postgres | 40/40 | 42/42 |
| Path 2: your ClickHouse | 40/40 | 42/42 |

