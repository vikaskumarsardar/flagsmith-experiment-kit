#!/usr/bin/env bash
# End-to-end test: fresh copy → self-hosted Flagsmith → bootstrap → setup → app → traffic → doctor,
# plus failure cases (unstable-id bug, kill switch, Flagsmith down, config drift).
#
#   npm run test:integration                            (~8 min: waits once for the 5-minute results refresh)
#   TEST_WAREHOUSE=clickhouse npm run test:integration         (same checks on path 1: profile `clickhouse`,
#                                                               ingestion server → ClickHouse)
#   TEST_WAREHOUSE=external-postgres npm run test:integration  (same checks on path 2: profile `kafka`, ingestion
#                                                               server → Kafka → warehouse delivery → your Postgres)
#   TEST_WAREHOUSE=external-clickhouse npm run test:integration (path 2 into your own ClickHouse: profile
#                                                               `kafka-clickhouse`)
#   TEST_INFRA=managed TEST_WAREHOUSE=…   (any mode, with every bundled database, Kafka and warehouse container
#                                          switched off (LOCAL_*=0) and replaced by stand-in "managed" services
#                                          under other names: scripts/test/managed-infra.yml, docs/PRODUCTION.md)
#
# Safe: it runs in a temporary copy under its own Docker Compose project, so your own
# stack's data is never touched. It needs port 8000 free (`docker compose stop` first). The app runs
# on port 3100 (TEST_APP_PORT), so your own `npm run dev` on 3000 can keep running.
# Works on Linux and macOS (bash 3.2+, lsof or ss, curl, node, docker).
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d)
R=$TMP/kit
export COMPOSE_PROJECT_NAME=fek-integration-test
PORT=${TEST_APP_PORT:-3100}
MODE=${TEST_WAREHOUSE:-local}
INFRA=${TEST_INFRA:-bundled}
case "$INFRA" in
  bundled) ;;
  managed) export COMPOSE_FILE=docker-compose.yml:docker-compose.production.yml:scripts/test/managed-infra.yml ;;
  *) echo "TEST_INFRA must be bundled or managed"; exit 2 ;;
esac
case "$MODE" in
  local) ;;
  clickhouse) export COMPOSE_PROFILES=clickhouse ;;
  external-postgres) export COMPOSE_PROFILES=kafka ;;
  external-clickhouse) export COMPOSE_PROFILES=kafka-clickhouse ;;
  *) echo "TEST_WAREHOUSE must be local, clickhouse, external-postgres or external-clickhouse"; exit 2 ;;
esac
export APP_URL=http://localhost:$PORT   # read by traffic and doctor
PASS=0; FAIL=0; FAILED=()

ok()   { PASS=$((PASS+1)); echo "  ✔ $1"; }
bad()  { FAIL=$((FAIL+1)); FAILED+=("$1: $2"); echo "  ✘ $1: $2"; }
check(){ local name=$1; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name" "failed: $*"; fi; }
strip(){ sed 's/\x1b\[[0-9;]*m//g'; }
api()  { curl -s -H "Authorization: Api-Key $FLAGSMITH_ORG_API_KEY" -H 'Content-Type: application/json' "$@"; }
# PID listening on a port: ss on Linux, lsof on macOS (no ss there).
port_pid(){ if command -v ss >/dev/null; then ss -ltnp 2>/dev/null | grep ":$1 " | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2
  else lsof -t -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -1; fi; }
# Anything accepting connections (also root-owned docker-proxy, which lsof can't see as a normal user).
port_in_use(){ (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
# Kill every process started from the temp copy (next, npm run dev…), then anything still on our port.
# (Next renames its server process to "next-server", so also kill whatever holds our port, and wait until it's free.)
app_stop(){ pkill -f "$R/" 2>/dev/null; local p; p=$(port_pid $PORT); [ -n "$p" ] && kill "$p" 2>/dev/null
  for _ in $(seq 1 20); do port_in_use $PORT || return 0; sleep 0.5; done; echo "  (warning: port $PORT still busy)"; }
set_weight(){ sed "s/weight: $1 }/weight: $2 }/" experiment.config.ts > "$TMP/cfg.new" && mv "$TMP/cfg.new" experiment.config.ts; }
app_start(){ app_stop; (cd "$R/app" && env "$@" nohup npx next start -p $PORT > "$TMP/app.log" 2>&1 &)
  for _ in $(seq 1 30); do curl -s -o /dev/null -I localhost:$PORT && return 0; sleep 1; done; return 1; }
visit(){ curl -s -c "$1" -b "$1" localhost:$PORT/ | grep -oE 'data-variant="[a-z]+"' | head -1 | cut -d'"' -f2; }
doctor_json(){ npm run -s doctor -- --json --no-probe 2>/dev/null; }
exposures(){ node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d);console.log(Object.values(j.results.variants).reduce((t,v)=>t+v.exposures,0))})'; }
cleanup(){ app_stop; (cd "$R" 2>/dev/null && docker compose down -v >/dev/null 2>&1); rm -rf "$TMP"; }

command -v lsof >/dev/null || command -v ss >/dev/null || { echo "Needs lsof or ss."; rm -rf "$TMP"; exit 2; }
PORTS="8000 $PORT"; [ "$MODE" != local ] && PORTS="$PORTS 8080"
for port in $PORTS; do
  if port_in_use $port; then
    echo "Port $port is in use. Stop your stack first (docker compose stop; stop npm run dev)."; rm -rf "$TMP"; exit 2
  fi
done
# Only now: from here on, anything on our app port is ours to stop.
trap cleanup EXIT

echo "== 1. Fresh copy → install → bootstrap → setup → production build   [warehouse: $MODE, infra: $INFRA]"
(cd "$ROOT" && git ls-files -co --exclude-standard -z | tar --null -T - -cf -) | (mkdir -p "$R" && cd "$R" && tar -xf -)
cd "$R" && cp .env.example .env
if [ "$MODE" = clickhouse ]; then   # the README's "Going to production → path 1" settings
  CHPW=$(openssl rand -hex 12)
  { echo "CLICKHOUSE_PASSWORD=$CHPW"; echo "INGESTION_DB_PASSWORD=$(openssl rand -hex 12)"
    echo "EXPERIMENTATION_CLICKHOUSE_URL=clickhouse://flagsmith:$CHPW@clickhouse:9000/flagsmith_exp"
    echo "EXPERIMENT_WAREHOUSE=clickhouse"; } >> .env
fi
if [ "$MODE" = external-postgres ]; then   # the README's "Going to production → path 2" settings
  { for v in INGESTION_DB_PASSWORD DELIVERY_DB_PASSWORD WAREHOUSE_ADMIN_PASSWORD WAREHOUSE_DB_PASSWORD; do echo "$v=$(openssl rand -hex 12)"; done
    echo "EXPERIMENT_WAREHOUSE=external-postgres"; } >> .env
fi
if [ "$MODE" = external-clickhouse ]; then   # path 2 into your own ClickHouse
  { for v in INGESTION_DB_PASSWORD DELIVERY_DB_PASSWORD WAREHOUSE_CH_ADMIN_PASSWORD WAREHOUSE_CH_PASSWORD; do echo "$v=$(openssl rand -hex 12)"; done
    echo "EXPERIMENT_WAREHOUSE=external-clickhouse"; } >> .env
fi
if [ "$MODE" != local ]; then   # docs/PRODUCTION.md: opt in to docker-compose.production.yml, events to the ingestion server
  sed "s|^FLAGSMITH_EVENTS_URL=.*|FLAGSMITH_EVENTS_URL=http://localhost:8080/|" .env > "$TMP/env" && mv "$TMP/env" .env
  echo "COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.yml:docker-compose.production.yml}" >> .env   # managed: + the overlay
fi
# Where Flagsmith's own database and the warehouse live, and who to query them as.
FS_DB=postgres; FS_DB_USER=postgres; FS_DB_NAME=flagsmith; WH_SCHEMA=flagsmith_exp
CH=clickhouse; CH_USER=flagsmith; WH_PG=warehouse-db; WH_PG_ADMIN=postgres; WH_PG_DB=warehouse
WH_CH=warehouse-clickhouse; WH_CH_ADMIN=admin
if [ "$INFRA" = managed ]; then   # docs/PRODUCTION.md → Managed services
  FS_DB=remote-flagsmith-db; FS_DB_USER=fsadmin; FS_DB_NAME=flagsmith_prod
  { echo "LOCAL_POSTGRES=0"; echo "FLAGSMITH_DB_HOST=$FS_DB"; echo "FLAGSMITH_DB_USER=$FS_DB_USER"; echo "FLAGSMITH_DB_NAME=$FS_DB_NAME"
    echo "LOCAL_KAFKA=0"; echo "KAFKA_BOOTSTRAP_SERVERS=remote-kafka:9092"; echo "LOCAL_WAREHOUSE=0"; } >> .env
  case "$MODE" in
    clickhouse) CH=remote-clickhouse; CH_USER=chingest
      grep -v '^EXPERIMENTATION_CLICKHOUSE_URL=' .env > "$TMP/env" && mv "$TMP/env" .env
      { echo "LOCAL_CLICKHOUSE=0"; echo "INGESTION_CLICKHOUSE_URL=http://$CH:8123"; echo "INGESTION_CLICKHOUSE_USER=$CH_USER"
        echo "EXPERIMENTATION_CLICKHOUSE_URL=clickhouse://$CH_USER:$CHPW@$CH:9000/flagsmith_exp"; } >> .env ;;
    external-postgres) WH_PG=remote-warehouse-db; WH_PG_ADMIN=whadmin; WH_PG_DB=analytics; WH_SCHEMA=experiments
      { echo "WAREHOUSE_DB_HOST=$WH_PG"; echo "WAREHOUSE_DB_ADMIN_USER=$WH_PG_ADMIN"; echo "WAREHOUSE_DB_NAME=$WH_PG_DB"
        echo "WAREHOUSE_DB_USER=fs_events"; echo "WAREHOUSE_DB_SCHEMA=$WH_SCHEMA"; } >> .env ;;
    external-clickhouse) WH_CH=remote-warehouse-ch; WH_CH_ADMIN=chadmin
      { echo "WAREHOUSE_CH_HOST=$WH_CH"; echo "WAREHOUSE_CH_ADMIN_USER=$WH_CH_ADMIN"; echo "WAREHOUSE_CH_USER=fs_events"; } >> .env ;;
  esac
fi
# Distinct visitors with an exposure in the pipeline's warehouse (where the results are computed from).
warehouse_exposures(){
  local q="SELECT count(DISTINCT identifier) FROM $WH_SCHEMA.events WHERE event = '\$flag_exposure'"
  case "$MODE" in
    clickhouse) docker compose exec -T $CH clickhouse-client --user $CH_USER --password "$CLICKHOUSE_PASSWORD" --query "$q" ;;
    external-postgres) docker compose exec -T $WH_PG psql -U $WH_PG_ADMIN -d $WH_PG_DB -Atc "$q" ;;
    external-clickhouse) docker compose exec -T $WH_CH clickhouse-client --user $WH_CH_ADMIN --password "$WAREHOUSE_CH_ADMIN_PASSWORD" --query "$q" ;;
  esac; }
check "compose up" docker compose up -d
if [ "$INFRA" = managed ]; then
  # Your own warehouse starts empty: the setup job creates Flagsmith's table, user and grants (retried while it boots).
  setup_wh(){ for _ in $(seq 1 30); do docker compose run --rm "$1" > "$TMP/whsetup" 2>&1 && return 0; sleep 2; done; return 1; }
  case "$MODE" in
    external-postgres) setup_wh warehouse-setup-postgres && setup_wh warehouse-setup-postgres \
      && ok "warehouse-setup-postgres prepares the empty warehouse (and is safe to re-run)" || bad "warehouse setup" "$(tail -3 "$TMP/whsetup")" ;;
    external-clickhouse) setup_wh warehouse-setup-clickhouse && setup_wh warehouse-setup-clickhouse \
      && ok "warehouse-setup-clickhouse prepares the empty warehouse (and is safe to re-run)" || bad "warehouse setup" "$(tail -3 "$TMP/whsetup")" ;;
  esac
  BUNDLED=$(docker compose ps -a --services | grep -xE 'postgres|kafka|clickhouse|warehouse-db|warehouse-clickhouse' | tr '\n' ' ')
  [ -z "$BUNDLED" ] && ok "no bundled database, Kafka or warehouse container started (LOCAL_*=0)" || bad "LOCAL_*=0" "started: $BUNDLED"
fi
check "npm install" npm install
npm run -s bootstrap > "$TMP/b1" 2>&1 && grep -q "status: connected" "$TMP/b1" && ok "bootstrap (warehouse connected)" || bad "bootstrap" "$(tail -2 "$TMP/b1")"
set -a; . ./.env; set +a
npm run -s setup -- --yes 2>&1 | strip > "$TMP/s1"; grep -q "✓ 5. start" "$TMP/s1" && ok "setup creates + starts the experiment" || bad "setup" "$(tail -3 "$TMP/s1")"
(cd app && npx next build > "$TMP/build.log" 2>&1) && ok "next build" || bad "next build" "see build output"
app_start SHOW_EXPERIMENT_BADGE=true && ok "app starts (production)" || bad "app start" "timeout"

echo "== 2. Idempotency"
npm run -s bootstrap > "$TMP/b2" 2>&1 && grep -q "already in .env" "$TMP/b2" && ! grep -q "created" "$TMP/b2" && ok "bootstrap rerun creates nothing" || bad "bootstrap rerun" "$(grep -E 'created|✗' "$TMP/b2")"
npm run -s setup 2>&1 | strip | grep -q "Nothing to do" && ok "setup rerun: nothing to do" || bad "setup rerun" "changes planned"

if [ "$MODE" = external-postgres ] || [ "$MODE" = external-clickhouse ]; then
  echo "== 2b. A broken warehouse password is repaired by re-running bootstrap"
  WH=localhost:8000/api/v1/environments/$FLAGSMITH_ENVIRONMENT_KEY/warehouse-connections
  WID=$(api "$WH/" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d)[0].id))')
  api -X PATCH "$WH/$WID/" -d '{"credentials":{"password":"not-the-password"}}' > /dev/null
  ST=$(api -X POST "$WH/$WID/test-warehouse-connection/" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).status))')
  [ "$ST" = errored ] && ok "a wrong warehouse password is detected (status errored)" || bad "broken password" "status=$ST"
  npm run -s bootstrap > "$TMP/b3" 2>&1
  grep -q "updated the warehouse connection" "$TMP/b3" && grep -q "status: connected" "$TMP/b3" \
    && ok "bootstrap re-run pushes the warehouse settings from .env and reconnects" || bad "warehouse repair" "$(tail -2 "$TMP/b3")"
fi

echo "== 3. App behaviour"
J=$TMP/jar; v1=$(visit "$J")
[ -n "$v1" ] && grep -q fs_uid "$J" && ok "first visit: variant '$v1' + fs_uid cookie" || bad "first visit" "variant='$v1'"
same=1; for _ in 1 2 3 4 5; do [ "$(visit "$J")" = "$v1" ] || same=0; done
[ $same = 1 ] && ok "same variant across 5 reloads" || bad "sticky" "variant changed"
seen=""; for _ in $(seq 1 12); do rm -f "$TMP/jx"; seen="$seen $(visit "$TMP/jx")"; done
echo "$seen" | grep -q control && echo "$seen" | grep -q outcome && ok "both variants served across 12 new visitors" || bad "both variants" "$seen"
[ "$(curl -s -I localhost:$PORT/ | grep -ci set-cookie)" = 0 ] && ok "HEAD does not mint an id" || bad "HEAD" "Set-Cookie on HEAD"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST localhost:$PORT/api/convert)" = 400 ] && ok "/api/convert without cookie → 400" || bad "convert without cookie" "not 400"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -b "$J" localhost:$PORT/api/convert)" = 204 ] && ok "/api/convert with cookie → 204" || bad "convert" "not 204"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Cookie: fs_uid=' localhost:$PORT/)" = 200 ] && ok "empty cookie still renders" || bad "empty cookie" "not 200"
curl -s localhost:$PORT/ | grep -q pricing_cta && ok "badge shown with SHOW_EXPERIMENT_BADGE=true" || bad "badge" "missing"
PAGE_VISITS=$((1 + 12 + 1 + 1))   # first visitor + 12 new + empty-cookie + badge (HEAD and reloads add none)

echo "== 4. Traffic → doctor (healthy)"
npm run -s traffic -- --visitors 1000 --concurrency 10 > "$TMP/t" 2>&1 && ok "traffic: 1000 visitors" || bad "traffic" "$(tail -2 "$TMP/t")"
TV=$(grep -E '^\s+(control|outcome) ' "$TMP/t" | awk '{s+=$2} END{print s}')
sleep 5
npm run -s doctor > "$TMP/d" 2>&1; rc=$?
[ $rc = 0 ] && ! strip < "$TMP/d" | grep -q "✘" && ok "doctor: no ✘, exit 0" || bad "doctor" "exit=$rc"
strip < "$TMP/d" | grep -q "Visitors keep the same id and variant.*always" && ok "identity probe passes" || bad "identity probe" "not passing"
doctor_json | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>JSON.parse(d))' && ok "--json is valid JSON" || bad "--json" "invalid"
echo "   (waiting for Flagsmith's 5-minute results refresh window…)"
for _ in $(seq 1 40); do npm run -s doctor -- --no-probe 2>&1 | strip | grep -q "refresh limited" || break; sleep 10; done
N=$(doctor_json | exposures); EXPECT=$((TV + PAGE_VISITS))
[ "$N" = "$EXPECT" ] && ok "exposures exact: Flagsmith $N = page visits $EXPECT (doctor's probes add none)" || bad "exposure count" "Flagsmith=$N expected=$EXPECT"
if [ "$MODE" != local ]; then
  WN=$(warehouse_exposures 2>&1)
  [ "$WN" = "$EXPECT" ] && ok "the $MODE warehouse holds every exposure ($WN visitors)" || bad "$MODE warehouse events" "warehouse=$WN expected=$EXPECT"
  PG=$(docker compose exec -T $FS_DB psql -U $FS_DB_USER -d $FS_DB_NAME -Atc "select count(*) from experimentation_sdkexperimentationevent" 2>&1)
  [ "$PG" = 0 ] && ok "nothing written to the Postgres fallback (all events via the ingestion server)" || bad "Postgres fallback" "$PG events"
fi

echo "== 5. Doctor catches the unstable-id bug"
app_start DEMO_BUG_UNSTABLE_ID=true
npm run -s doctor > "$TMP/d5" 2>&1; rc=$?
[ $rc = 1 ] && strip < "$TMP/d5" | grep -q "✘ Visitors keep the same id" && ok "bug mode → ✘ identity, exit 1" || bad "bug mode" "exit=$rc"
app_start

echo "== 5b. FLAGSMITH_EVENTS_URL is honoured (production ingestion-server setting)"
# Default URL: a click is delivered and the SDK reports no rejected events…
curl -s -o /dev/null -X POST -b "$J" localhost:$PORT/api/convert; sleep 4
! grep -q "rejected" "$TMP/app.log" && ok "default events URL delivers without rejections" || bad "default events URL" "$(grep -m1 rejected "$TMP/app.log")"
# …and a custom URL is really used: Flagsmith's own access log must show the request on that path.
if app_start FLAGSMITH_EVENTS_URL=http://localhost:8000/custom-events-url-check/; then
  curl -s -o /dev/null -X POST -b "$J" localhost:$PORT/api/convert; sleep 4
  docker compose logs flagsmith --since 2m 2>&1 | grep -q "/custom-events-url-check/v1/events" \
    && ok "events go to FLAGSMITH_EVENTS_URL when set" || bad "FLAGSMITH_EVENTS_URL" "Flagsmith never received a request on the custom path"
else bad "FLAGSMITH_EVENTS_URL" "app did not start"; fi
app_start

echo "== 6. Kill switch (pause)"
E=localhost:8000/api/v1/environments/$FLAGSMITH_ENVIRONMENT_KEY
EXP=$(api "$E/experiments/" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).results[0].id))')
api -X POST "$E/experiments/$EXP/pause/" > /dev/null
html=$(curl -s -b "$J" localhost:$PORT/)
echo "$html" | grep -q 'data-variant="control"' && echo "$html" | grep -q 'not enrolled' && ok "paused → everyone sees control" || bad "pause" "variant still served"
npm run -s doctor -- --no-probe 2>&1 | strip | grep -q "! Experiment is running.*paused" && ok "doctor warns: paused" || bad "doctor paused" "no warning"
api -X POST "$E/experiments/$EXP/start/" > /dev/null
[ "$(visit "$J")" = "$v1" ] && ok "resumed → same variant as before" || bad "resume" "variant changed"

echo "== 7. Flagsmith down → app degrades to control"
docker compose stop flagsmith > /dev/null 2>&1
code=$(curl -s -o "$TMP/down.html" -w '%{http_code}' -b "$J" localhost:$PORT/)
[ "$code" = 200 ] && grep -q 'data-variant="control"' "$TMP/down.html" && grep -q fallback "$TMP/down.html" && ok "page 200 with control + fallback" || bad "Flagsmith down" "code=$code"
c2=$(curl -s -o /dev/null -w '%{http_code}' -X POST -b "$J" localhost:$PORT/api/convert)
{ [ "$c2" = 204 ] || [ "$c2" = 503 ]; } && ok "/api/convert does not 500 (got $c2)" || bad "convert while down" "$c2"
npm run -s doctor 2>&1 | strip | grep -q "✗" && ok "doctor fails with a friendly error" || bad "doctor while down" "no friendly error"
docker compose start flagsmith > /dev/null 2>&1
for _ in $(seq 1 40); do curl -s -o /dev/null localhost:8000/health/liveness/ && break; sleep 2; done
[ -n "$(visit "$J")" ] && ok "recovers after Flagsmith restarts" || bad "recovery" "no variant"

echo "== 8. Config validation + drift"
cp experiment.config.ts "$TMP/cfg"
set_weight 50 30
npm run -s setup > "$TMP/s8" 2>&1; rc=$?
[ $rc = 2 ] && strip < "$TMP/s8" | grep -q "outcome 50% vs config 30%" && ok "drift detected, exit 2" || bad "drift" "exit=$rc"
set_weight 30 120
npm run -s setup 2>&1 | strip | grep -q "must stay below 100" && ok "invalid weights rejected" || bad "validation" "not rejected"
cp "$TMP/cfg" experiment.config.ts
npm run -s traffic -- --rate outcome=14 2>&1 | grep -q "between 0 and 1" && ok "traffic rejects a bad --rate" || bad "traffic args" "accepted"

echo "== 9. Doctor without the app"
app_stop
npm run -s doctor 2>&1 | strip | grep -q "– Visitors keep.*not reachable" && ok "probe skipped when the app is down" || bad "probe skip" "?"

echo "== 10. npm run dev"
(cd "$R" && nohup npm run dev -w @kit/app -- -p "$PORT" > "$TMP/dev.log" 2>&1 &)
for _ in $(seq 1 60); do curl -s -o /dev/null -I localhost:$PORT && break; sleep 1; done
curl -s -H 'x-experiment-probe: 1' -H 'Cookie: fs_uid=dev-check' localhost:$PORT/ | grep -q data-variant && ok "next dev renders the experiment" || bad "next dev" "no variant"

echo; echo "==== $PASS passed, $FAIL failed"
for f in ${FAILED[@]+"${FAILED[@]}"}; do echo "  ✘ $f"; done
[ $FAIL = 0 ]
