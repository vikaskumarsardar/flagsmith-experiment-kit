/**
 * npm run doctor [-- --no-probe] [-- --json]
 *
 * Checks that the experiment in experiment.config.ts is wired correctly, catching the
 * four mistakes that silently invalidate an A/B test, then explains the result in plain English:
 *   1. unstable visitor id        → variant flips between visits, conversions don't line up
 *   2. exposures on one side only → or a split far from the configured weights (SRM)
 *   3. exposures but no conversions → metric event not firing / name mismatch
 *   4. boolean flag converted late → experiments need a multivariate flag from the start
 */
import { experiment as cfg } from '../../experiment.config.js';
import { Api, ApiError } from './lib/api.js';
import { apiUrl, env } from './lib/env.js';
import { pct, sampleSizePerArm, srmPValue } from './lib/stats.js';
import { bold, cyan, dim, green, red, yellow } from './lib/term.js';
import { activeWarehouse, isClickHouseManaged, isExternalClickHouse, isExternalPostgres, isFlagsmithDb, warehouseMode } from './lib/warehouse.js';

// ── Types & output ───────────────────────────────────────────────────────
type Status = 'pass' | 'warn' | 'fail' | 'skip';
type Check = { id: CheckId; title: string; status: Status; detail: string; fix?: string };

const TITLES = {
  warehouse: 'Events are stored',
  flag: 'Flag exists',
  multivariate: 'Flag is multivariate from the start',
  experiment: 'Experiment is running',
  freshness: 'Results are up to date',
  exposures: 'Exposures are recorded',
  balance: 'Both sides get traffic, in the right ratio',
  conversions: 'Conversions are recorded',
  identity: 'Visitors keep the same id and variant',
} as const;
type CheckId = keyof typeof TITLES;

const ICON: Record<Status, string> = { pass: green('✔'), warn: yellow('!'), fail: red('✘'), skip: dim('–') };

const checks: Check[] = [];
function report(id: CheckId, status: Status, detail: string, fix?: string) {
  checks.push({ id, title: TITLES[id], status, detail, fix });
}

// ── Inputs ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const probe = !args.includes('--no-probe');
const APP_URL = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const keys = [cfg.control.key, ...cfg.variations.map((v) => v.key)];
const shares = [100 - cfg.variations.reduce((t, v) => t + v.weight, 0), ...cfg.variations.map((v) => v.weight)].map((w) => w / 100);

/** Per-variant exposures (n) and conversions from a results payload. */
function tally(metric: any) {
  const n = (k: string) => Number(metric?.variants?.[k]?.n ?? 0);
  const conv = (k: string) => Number(metric?.variants?.[k]?.sum ?? 0);
  return { n, conv, totalN: keys.reduce((t, k) => t + n(k), 0), totalConv: keys.reduce((t, k) => t + conv(k), 0) };
}
type Tally = ReturnType<typeof tally>;

// ── Flagsmith reads ──────────────────────────────────────────────────────
/** Refresh results if allowed (once per 5 min), otherwise use the latest cached ones. */
async function freshResults(api: Api, E: string, experimentId: number) {
  let refreshed = true;
  let retryInSec: number | undefined;
  try {
    await api.post(`${E}/experiments/${experimentId}/results/refresh/`);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 429)) throw e;
    refreshed = false;
    retryInSec = Number(JSON.stringify(e.body).match(/in (\d+) seconds/)?.[1]) || undefined;
  }
  let res: any;
  let pending = false;
  for (let i = 0; i < 30; i++) {
    res = (await api.get(`${E}/experiments/${experimentId}/results/`)).results;
    pending = Boolean(refreshed && res?.refresh_requested_at && (!res.as_of || res.as_of < res.refresh_requested_at));
    if (!pending) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const failed = Boolean(res?.last_error_at && (!res.as_of || res.last_error_at > res.as_of));
  return { res, refreshed: refreshed && !pending && !failed, retryInSec, pending, failed };
}
type Results = Awaited<ReturnType<typeof freshResults>>;

/** Load the page like a visitor and read the variant + id cookie. */
async function visit(cookie?: string) {
  // The probe header makes the app evaluate without recording an exposure, so doctor doesn't add users.
  const r = await fetch(`${APP_URL}/`, { headers: { 'x-experiment-probe': '1', ...(cookie ? { cookie } : {}) }, redirect: 'manual' });
  const html = await r.text();
  const setCookie = r.headers.getSetCookie().find((c) => c.startsWith('fs_uid='));
  return { setCookie: setCookie?.split(';')[0], variant: html.match(/data-variant="([^"]+)"/)?.[1] };
}

// ── Checks ───────────────────────────────────────────────────────────────
function checkWarehouse(wh: any) {
  if (wh?.status === 'connected') report('warehouse', 'pass', `warehouse "${wh.name}" connected (${isFlagsmithDb(wh) ? 'Flagsmith database' : isClickHouseManaged(wh) ? 'ClickHouse via ingestion server' : isExternalPostgres(wh) ? 'your Postgres via Kafka' : isExternalClickHouse(wh) ? 'your ClickHouse via Kafka' : wh.warehouse_type})`);
  else report('warehouse', 'fail', wh ? `warehouse is "${wh.status}"` : 'no warehouse connection', 'npm run bootstrap');
}

/** Mistake 4: the flag must be multivariate from the start. */
function checkMultivariate(feature: any) {
  if (feature.type === 'MULTIVARIATE') report('multivariate', 'pass', `${cfg.flag}: ${feature.multivariate_options.length} variation(s) + control`);
  else report('multivariate', 'fail', `${cfg.flag} is ${feature.type}. A boolean converted mid-test invalidates earlier exposures`, 'create a new multivariate flag (new name) and restart the experiment');
}

function checkExperiment(exp: any) {
  const status: Status = exp.status === 'running' ? 'pass' : exp.status === 'created' ? 'fail' : 'warn';
  const note = exp.status === 'paused' ? ' (everyone sees control)' : '';
  report('experiment', status, `#${exp.id} "${exp.name}" is ${exp.status}${note}`, exp.status === 'created' ? 'npm run setup (starts it)' : undefined);
}

function checkFreshness({ res, refreshed, retryInSec, pending, failed }: Results) {
  const ageSec = res?.as_of ? (Date.now() - Date.parse(res.as_of)) / 1000 : Infinity;
  const later = `run doctor again after ${retryInSec ? new Date(Date.now() + retryInSec * 1000).toLocaleTimeString() : 'a few minutes'}`;
  if (failed) report('freshness', 'warn', `the last refresh failed (${res.last_error_at}); showing older results`, 'check the Flagsmith logs: docker compose logs flagsmith-task-processor');
  else if (pending) report('freshness', 'warn', 'a refresh is still running; showing the previous results', 'run doctor again in a minute');
  else if (!refreshed && !res?.as_of) report('freshness', 'warn', 'results have never been computed yet', later);
  else if (!refreshed && ageSec > 30) report('freshness', 'warn', `results are ${Math.round(ageSec / 60)} min old; Flagsmith allows one refresh per 5 min`, later);
}

function checkExposures({ n, totalN }: Tally) {
  if (totalN > 0) report('exposures', 'pass', keys.map((k) => `${k} ${n(k)}`).join(' · '));
  else report('exposures', 'warn', 'no exposures yet. No traffic, or events are not arriving', 'call getExperimentFlag (not getValue) for an identified user, and check the events URL. The SDK hides send errors');
}

/** Mistake 2: one-sided exposures, or a split that doesn't match the weights (sample ratio mismatch). */
function checkBalance({ n, totalN }: Tally) {
  const split = (withKeys: boolean) => keys.map((k) => `${withKeys ? `${k} ` : ''}${((n(k) / totalN) * 100).toFixed(0)}%`).join(' / ');
  const empty = keys.filter((k) => n(k) === 0);
  const p = srmPValue(keys.map(n), shares);
  if (totalN < 20) report('balance', 'skip', `need ≥ 20 exposures (have ${totalN})`);
  else if (empty.length) report('balance', 'fail', `no exposures for ${empty.join(', ')}`, 'the flag is read in one place but rendered from another; render exactly what getExperimentFlag returned');
  else if (p < 0.001) report('balance', 'fail', `split ${split(true)} vs configured ${shares.map((s) => `${(s * 100).toFixed(0)}%`).join(' / ')} (sample ratio mismatch, p=${p.toExponential(1)})`, 'something drops or duplicates one side: bots, redirects, caching, or a crash in one variation');
  else report('balance', 'pass', `split ${split(false)}, as configured (SRM p=${p.toFixed(2)})`);
}

/** Mistake 3: exposures rise but conversions stay flat (event not firing, or a name mismatch). */
function checkConversions({ n, conv, totalN, totalConv }: Tally, eventNames: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const event = cfg.metric.event;
  const lookalike = eventNames.includes(event) ? undefined : eventNames.find((x) => norm(x) === norm(event));
  if (lookalike) report('conversions', 'fail', `the app sends "${lookalike}", but the metric counts "${event}" (names are case-sensitive)`, `trackEvent('${event}', …)`);
  else if (totalN < 30) report('conversions', 'skip', `need ≥ 30 exposures (have ${totalN})`);
  else if (totalConv === 0) report('conversions', 'fail', `${totalN} exposed users, 0 conversions${eventNames.length && !eventNames.includes(event) ? `; "${event}" was never received` : ''}`, `call trackEvent('${event}') at the moment of conversion, with the SAME identifier used for getExperimentFlag`);
  else report('conversions', 'pass', keys.map((k) => `${k} ${conv(k)}/${n(k)} (${((conv(k) / Math.max(1, n(k))) * 100).toFixed(1)}%)`).join(' · '));
}

/** Mistake 1: unstable visitor id. Probe the running app like a returning visitor. */
async function checkIdentity() {
  try {
    const first = await visit();
    if (!first.variant) return report('identity', 'skip', `no data-variant on ${APP_URL}/ (custom app?)`);
    if (!first.setCookie) return report('identity', 'fail', 'first visit got no fs_uid cookie', 'persist an id for anonymous visitors (cookie / localStorage) before evaluating the flag');
    const seen = [first.variant];
    let reissued = 0;
    for (let i = 0; i < 4; i++) {
      const v = await visit(first.setCookie);
      seen.push(v.variant ?? '?');
      if (v.setCookie && v.setCookie !== first.setCookie) reissued++;
    }
    if (new Set(seen).size === 1 && reissued === 0) report('identity', 'pass', `5 visits with one cookie → always "${first.variant}" (probe at ${APP_URL})`);
    else report('identity', 'fail', `5 visits with one cookie → ${seen.join(', ')}${reissued ? `; a new id was issued ${reissued}×` : ''}`, 'reuse the visitor id from the cookie; a fresh random id per request reassigns users every visit');
  } catch {
    report('identity', 'skip', `app not reachable at ${APP_URL} (start it, or pass --no-probe)`);
  }
}

// ── Verdict ──────────────────────────────────────────────────────────────
function verdict(metric: any, { n, conv, totalN }: Tally): string {
  if (checks.some((c) => c.status === 'fail')) return 'Fix the ✘ checks first. These results can\'t be trusted yet.';
  const best = cfg.variations
    .map((v) => ({ key: v.key, inf: metric?.inference?.[v.key] }))
    .filter((x) => x.inf)
    .sort((a, b) => b.inf.chance_to_win - a.inf.chance_to_win)[0];
  if (!best || totalN < 100) {
    return checks.some((c) => c.id === 'freshness')
      ? `Results are stale (${totalN} users as of the last refresh). Run doctor again later.`
      : `Not enough data yet (${totalN} users). Keep the test running.`;
  }
  const { lift, ci_low, ci_high, chance_to_win } = best.inf;
  const range = `95% interval ${pct(ci_low)} to ${pct(ci_high)}`;
  // The rules below read a positive lift as better. For a "lower is better" metric that reading would be
  // backwards, and it isn't verified how Flagsmith orients chance_to_win there, so report the numbers only.
  if ((cfg.metric.direction as string) !== 'up') {
    return `"${best.key}" vs control: ${pct(lift)} ${cfg.metric.name.toLowerCase()} (${range}, ${(chance_to_win * 100).toFixed(0)}% chance to win). `
      + 'This metric is "lower is better": read the verdict in the Flagsmith dashboard.';
  }
  if (ci_low > 0 && chance_to_win >= 0.95) {
    return `"${best.key}" beats control: ${pct(lift)} ${cfg.metric.name.toLowerCase()} (${range}, ${(chance_to_win * 100).toFixed(1)}% chance to win). Safe to ship "${best.key}".`;
  }
  if (ci_high < 0 && chance_to_win <= 0.05) return `Control wins: "${best.key}" is ${pct(lift)} (${range}). Keep control.`;
  const rate = (k: string) => conv(k) / Math.max(1, n(k));
  const need = sampleSizePerArm((rate(cfg.control.key) + rate(best.key)) / 2, Math.abs(rate(best.key) - rate(cfg.control.key)));
  const more = Number.isFinite(need) ? Math.max(0, need - Math.min(n(cfg.control.key), n(best.key))) : undefined;
  const advice = more ? ` If the effect is real, expect to need ~${more.toLocaleString()} more users per variation.`
    : more === 0 ? ' You already have a large sample, so the difference may just be noise.' : ' Keep collecting.';
  return `No winner yet: "${best.key}" is ${pct(lift)} but the ${range} still includes 0 (${(chance_to_win * 100).toFixed(0)}% chance to win).${advice}`;
}

// ── Output ───────────────────────────────────────────────────────────────
function render(text: string, subtitle?: string, footer?: string) {
  const lines = [bold(`\nFlagsmith experiment doctor: ${cfg.name}`)];
  if (subtitle) lines.push(dim(`  ${subtitle}`));
  lines.push('');
  for (const c of checks) {
    lines.push(`  ${ICON[c.status]} ${c.title.padEnd(44)} ${dim(c.detail)}`);
    if (c.fix && c.status !== 'pass') lines.push(`      ${cyan(`→ ${c.fix}`)}`);
  }
  lines.push(`\n  ${bold('Verdict:')} ${text}\n`);
  if (footer) lines.push(dim(`  ${footer}\n`));
  console.log(lines.join('\n'));
}

function finish(text: string, extra: { json?: object; subtitle?: string; footer?: string } = {}) {
  if (asJson) console.log(JSON.stringify({ ...extra.json, checks, verdict: text }, null, 2));
  else render(text, extra.subtitle, extra.footer);
  if (checks.some((c) => c.status === 'fail')) process.exitCode = 1;
}

// ── Main ─────────────────────────────────────────────────────────────────
async function main() {
  const envKey = env('FLAGSMITH_ENVIRONMENT_KEY');
  const projectId = env('FLAGSMITH_PROJECT_ID');
  const api = Api.withApiKey(env('FLAGSMITH_ORG_API_KEY'));
  const E = `environments/${envKey}`;

  const wh = activeWarehouse(await api.getAll(`${E}/warehouse-connections/`), warehouseMode(process.env.EXPERIMENT_WAREHOUSE));
  checkWarehouse(wh);

  const feature = (await api.getAll(`projects/${projectId}/features/?search=${cfg.flag}`)).find((f) => f.name === cfg.flag);
  if (!feature) {
    report('flag', 'fail', `no flag "${cfg.flag}"`, 'npm run setup');
    return finish('Not set up yet.');
  }
  checkMultivariate(feature);

  const experiments = (await api.getAll(`${E}/experiments/`)).filter((x) => x.feature?.id === feature.id);
  const exp = experiments.find((x) => x.status === 'running') ?? experiments.find((x) => x.status === 'paused')
    ?? experiments.sort((a, b) => (b.ended_at ?? '').localeCompare(a.ended_at ?? ''))[0];
  if (!exp) {
    report('experiment', 'fail', 'no experiment on this flag', 'npm run setup');
    return finish('Not set up yet.');
  }
  checkExperiment(exp);

  let eventNames: string[] = [];
  try { eventNames = (await api.get(`${E}/warehouse-connections/${wh.id}/events/`)).events ?? []; } catch { /* older servers */ }

  const results = await freshResults(api, E, exp.id);
  checkFreshness(results);
  const metric = results.res?.payload?.metrics?.[0];
  const t = tally(metric);
  checkExposures(t);
  checkBalance(t);
  checkConversions(t, eventNames);
  if (probe) await checkIdentity();

  const asOf = results.res?.as_of ? new Date(results.res.as_of).toLocaleTimeString() : 'never';
  finish(verdict(metric, t), {
    json: {
      experiment: { id: exp.id, status: exp.status, flag: cfg.flag },
      results: { asOf: results.res?.as_of, refreshed: results.refreshed, variants: Object.fromEntries(keys.map((k) => [k, { exposures: t.n(k), conversions: t.conv(k) }])), inference: metric?.inference ?? null },
    },
    subtitle: `flag ${cfg.flag} · metric ${cfg.metric.event} · results as of ${asOf}${results.refreshed ? '' : ' (refresh limited to once per 5 min)'}`,
    footer: `Dashboard: ${apiUrl().replace(/api\/v1\/$/, '')}project/${projectId}/environment/${envKey}/experiments/${exp.id}`,
  });
}

main().catch((e) => { console.error(`\n✗ ${e.message}`); process.exit(1); });
