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
2. **The SDK sends experiment events to Flagsmith Cloud by default.** The Node SDK's events URL doesn't follow `apiUrl`: unless you set `eventsApiUrl`, exposures and conversions go to `https://events.api.flagsmith.com/`, which rejects a self-hosted key. Setting it to the obvious `apiUrl` (`…/api/v1/`) fails too, because the SDK appends `v1/events` and posts to `…/api/v1/v1/events` (405). **The SDK drops these failures silently.** The kit sets `eventsApiUrl` to `…/api/`, so events reach `/api/v1/events` ([`shared/self-hosted.ts`](shared/self-hosted.ts)).
3. **Kill switch during a test:** turning the flag off in the environment doesn't change what enrolled users see while an experiment runs. **Pause the experiment** instead.
4. **SDK users outside the rollout are still bucketed into a variant.** Check `flag.experiment.inExperiment` and render control when it's false.

---

## Going to production

The default setup keeps everything inside Flagsmith's own Postgres, which is all you need to run real experiments. When you outgrow it, the same app, `setup` and `doctor` work unchanged against a production pipeline. **[docs/PRODUCTION.md](docs/PRODUCTION.md)** covers it, all optional and opt-in:

- **Path 1:** Flagsmith's ingestion server → ClickHouse (how Flagsmith Cloud stores events).
- **Path 2:** ingestion server → Kafka → warehouse delivery → **your own Postgres or ClickHouse**.
- **Managed services:** Flagsmith's database, Kafka and the warehouse can each be RDS/Aurora, MSK or ClickHouse Cloud.

Every mode runs the full integration suite. Building these paths turned up two problems in Flagsmith itself:
- **Flagsmith's documented ClickHouse permissions aren't enough.** Warehouse delivery also needs `CREATE TEMPORARY TABLE`, or every insert fails (error 497).
- **The Node SDK sends experiment events to Flagsmith Cloud by default**, even when `apiUrl` points at your own server, and the obvious fix (`eventsApiUrl = apiUrl`) doubles the `v1` and gets a 405. Both fail silently. The kit sets the right URL (`shared/self-hosted.ts`).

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
```

The same suite runs on every production mode: see [docs/PRODUCTION.md → Tests](docs/PRODUCTION.md#tests).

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
docker-compose.yml        self-hosted Flagsmith (pinned 2.295.2, Experimentation on): all the default setup runs
docker-compose.production.yml  opt-in pipelines and managed services (docs/PRODUCTION.md)
experiment.config.ts      the experiment: flag, copy, weights, metric
app/                      Next.js 16 demo app (proxy.ts, page.tsx, api/convert)
scripts/src/              bootstrap · setup · doctor · traffic (+ lib/: api client, stats, env)
scripts/test/             integration.sh: end-to-end test
shared/self-hosted.ts     the self-hosted events URL, shared by app and scripts
fixtures/                 real API responses the scripts were built against
FACTS.md · PLAN.md        verified facts + build log from the hackathon
```

## Limitations

- `traffic` is **simulated**: click probabilities per variant are set in the script (default 10% vs 14%). The results show what Flagsmith measured from that traffic. They aren't a claim about real users.
- The "Flagsmith database" warehouse is meant for trying Experimentation. For production, use a dedicated pipeline and warehouse: see [docs/PRODUCTION.md](docs/PRODUCTION.md).
- One experiment per kit. To test something else, edit `experiment.config.ts` with a **new flag name**.
- The SDK buffers events (flushed every 2 s here). Stopping the server can drop the last few.

## How it was built

Built with Claude Code as an AI pair programmer. The build log, with test results for each step, is in [PLAN.md](PLAN.md), and every Flagsmith detail the code relies on is in [FACTS.md](FACTS.md) with its source.

## License

MIT
