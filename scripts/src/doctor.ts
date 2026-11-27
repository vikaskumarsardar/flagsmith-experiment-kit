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

type Status = 'pass' | 'warn' | 'fail' | 'skip';
type Check = { id: string; title: string; status: Status; detail: string; fix?: string };

const ICON: Record<Status, string> = { pass: '\x1b[32m✔\x1b[0m', warn: '\x1b[33m!\x1b[0m', fail: '\x1b[31m✘\x1b[0m', skip: '\x1b[2m–\x1b[0m' };
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const probe = !args.includes('--no-probe');
const APP_URL = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');

// Filled in main(), so a missing .env gives a friendly error instead of a stack trace.
let envKey = '', projectId = '', E = '';
let api: Api;
const checks: Check[] = [];
const add = (c: Check) => checks.push(c);

/** Refresh results if allowed (once per 5 min), otherwise use the latest cached ones. */
async function freshResults(experimentId: number) {
  let refreshed = true;
  let retryInSec: number | undefined;
  try {
    await api.post(`${E}/experiments/${experimentId}/results/refresh/`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) {
      refreshed = false;
      retryInSec = Number(JSON.stringify(e.body).match(/in (\d+) seconds/)?.[1]) || undefined;
    } else throw e;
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

/** Load the page like a visitor and read the variant + id cookie. */
async function visit(cookie?: string) {
  // The probe header makes the app evaluate without recording an exposure, so doctor doesn't add users.
  const r = await fetch(`${APP_URL}/`, { headers: { 'x-experiment-probe': '1', ...(cookie ? { cookie } : {}) }, redirect: 'manual' });
  const html = await r.text();
  const setCookie = r.headers.getSetCookie().find((c) => c.startsWith('fs_uid='));
  const variant = html.match(/data-variant="([^"]+)"/)?.[1];
  return { setCookie: setCookie?.split(';')[0], variant };
}

function printEarly() {
  if (asJson) console.log(JSON.stringify({ checks, verdict: 'Not set up yet.' }, null, 2));
  else {
    console.log(bold(`\nFlagsmith experiment doctor: ${cfg.name}\n`));
    for (const c of checks) console.log(`  ${ICON[c.status]} ${c.title.padEnd(44)} ${dim(c.detail)}${c.fix ? `\n      \x1b[36m→ ${c.fix}\x1b[0m` : ''}`);
    console.log(`\n  ${bold('Verdict:')} Not set up yet.\n`);
  }
  process.exitCode = 1;
}

async function main() {
  envKey = env('FLAGSMITH_ENVIRONMENT_KEY');
  projectId = env('FLAGSMITH_PROJECT_ID');
  api = Api.withApiKey(env('FLAGSMITH_ORG_API_KEY'));
  E = `environments/${envKey}`;
  // ── Setup ──────────────────────────────────────────────────────────────
  const wh = (await api.getAll(`${E}/warehouse-connections/`))[0];
  add(wh?.status === 'connected'
    ? { id: 'warehouse', title: 'Events are stored', status: 'pass', detail: `warehouse "${wh.name}" connected` }
    : { id: 'warehouse', title: 'Events are stored', status: 'fail', detail: wh ? `warehouse is "${wh.status}"` : 'no warehouse connection', fix: 'npm run bootstrap' });

  const feature = (await api.getAll(`projects/${projectId}/features/?search=${cfg.flag}`)).find((f) => f.name === cfg.flag);
  if (!feature) {
    add({ id: 'flag', title: 'Flag exists', status: 'fail', detail: `no flag "${cfg.flag}"`, fix: 'npm run setup' });
    return printEarly();
  }
  // Mistake 4
  add(feature.type === 'MULTIVARIATE'
    ? { id: 'multivariate', title: 'Flag is multivariate from the start', status: 'pass', detail: `${cfg.flag}: ${feature.multivariate_options.length} variation(s) + control` }
    : { id: 'multivariate', title: 'Flag is multivariate from the start', status: 'fail', detail: `${cfg.flag} is ${feature.type}. A boolean converted mid-test invalidates earlier exposures`, fix: 'create a new multivariate flag (new name) and restart the experiment' });

  const experiments = (await api.getAll(`${E}/experiments/`)).filter((x) => x.feature?.id === feature.id);
  const exp = experiments.find((x) => x.status === 'running') ?? experiments.find((x) => x.status === 'paused')
    ?? experiments.sort((a, b) => (b.ended_at ?? '').localeCompare(a.ended_at ?? ''))[0];
  if (!exp) {
    add({ id: 'experiment', title: 'Experiment is running', status: 'fail', detail: 'no experiment on this flag', fix: 'npm run setup' });
    return printEarly();
  }
  add({
    id: 'experiment', title: 'Experiment is running',
    status: exp.status === 'running' ? 'pass' : exp.status === 'paused' ? 'warn' : exp.status === 'created' ? 'fail' : 'warn',
    detail: `#${exp.id} "${exp.name}" is ${exp.status}${exp.status === 'paused' ? ' (everyone sees control)' : ''}`,
    fix: exp.status === 'created' ? 'npm run setup (starts it)' : undefined,
  });

  // ── Event names seen by the warehouse ─────────────────────────────────
  let names: string[] = [];
  try { names = (await api.get(`${E}/warehouse-connections/${wh.id}/events/`)).events ?? []; } catch { /* older servers */ }

  // ── Results ───────────────────────────────────────────────────────────
  const { res, refreshed, retryInSec, pending, failed } = await freshResults(exp.id);
  const ageSec = res?.as_of ? (Date.now() - Date.parse(res.as_of)) / 1000 : Infinity;
  const when = retryInSec ? new Date(Date.now() + retryInSec * 1000).toLocaleTimeString() : 'in a few minutes';
  if (failed) {
    add({ id: 'freshness', title: 'Results are up to date', status: 'warn', detail: `the last refresh failed (${res.last_error_at}); showing older results`, fix: 'check the Flagsmith logs: docker compose logs flagsmith-task-processor' });
  } else if (pending) {
    add({ id: 'freshness', title: 'Results are up to date', status: 'warn', detail: 'a refresh is still running; showing the previous results', fix: 'run doctor again in a minute' });
  } else if (!refreshed && !res?.as_of) {
    add({ id: 'freshness', title: 'Results are up to date', status: 'warn', detail: 'results have never been computed yet', fix: `run doctor again after ${when}` });
  } else if (!refreshed && ageSec > 30) {
    add({ id: 'freshness', title: 'Results are up to date', status: 'warn', detail: `results are ${Math.round(ageSec / 60)} min old; Flagsmith allows one refresh per 5 min`, fix: `run doctor again after ${when}` });
  }
  const m = res?.payload?.metrics?.[0];
  const keys = [cfg.control.key, ...cfg.variations.map((v) => v.key)];
  const n = (k: string) => Number(m?.variants?.[k]?.n ?? 0);
  const conv = (k: string) => Number(m?.variants?.[k]?.sum ?? 0);
  const totalN = keys.reduce((t, k) => t + n(k), 0);
  const totalConv = keys.reduce((t, k) => t + conv(k), 0);

  // Exposures at all
  add(totalN > 0
    ? { id: 'exposures', title: 'Exposures are recorded', status: 'pass', detail: keys.map((k) => `${k} ${n(k)}`).join(' · ') }
    : { id: 'exposures', title: 'Exposures are recorded', status: 'warn', detail: 'no exposures yet. No traffic, or events are not arriving', fix: 'call getExperimentFlag (not getValue) for an identified user, and check the events URL. The SDK hides send errors' });

  // Mistake 2: one-sided exposures / SRM
  const shares = [100 - cfg.variations.reduce((t, v) => t + v.weight, 0), ...cfg.variations.map((v) => v.weight)].map((w) => w / 100);
  const empty = keys.filter((k) => n(k) === 0);
  const srmP = srmPValue(keys.map(n), shares);
  if (totalN < 20) add({ id: 'balance', title: 'Both sides get traffic, in the right ratio', status: 'skip', detail: `need ≥ 20 exposures (have ${totalN})` });
  else if (empty.length) add({ id: 'balance', title: 'Both sides get traffic, in the right ratio', status: 'fail', detail: `no exposures for ${empty.join(', ')}`, fix: 'the flag is read in one place but rendered from another; render exactly what getExperimentFlag returned' });
  else if (srmP < 0.001) add({ id: 'balance', title: 'Both sides get traffic, in the right ratio', status: 'fail', detail: `split ${keys.map((k) => `${k} ${((n(k) / totalN) * 100).toFixed(0)}%`).join(' / ')} vs configured ${shares.map((s) => (s * 100).toFixed(0) + '%').join(' / ')} (sample ratio mismatch, p=${srmP.toExponential(1)})`, fix: 'something drops or duplicates one side: bots, redirects, caching, or a crash in one variation' });
  else add({ id: 'balance', title: 'Both sides get traffic, in the right ratio', status: 'pass', detail: `split ${keys.map((k) => `${((n(k) / totalN) * 100).toFixed(0)}%`).join(' / ')}, as configured (SRM p=${srmP.toFixed(2)})` });

  // Mistake 3: exposures but conversions flat
  const nameHint = names.includes(cfg.metric.event) ? undefined : names.find((x) => x !== cfg.metric.event && x.toLowerCase().replace(/[^a-z]/g, '') === cfg.metric.event.toLowerCase().replace(/[^a-z]/g, ''));
  if (nameHint) add({ id: 'conversions', title: 'Conversions are recorded', status: 'fail', detail: `the app sends "${nameHint}", but the metric counts "${cfg.metric.event}" (names are case-sensitive)`, fix: `trackEvent('${cfg.metric.event}', …)` });
  else if (totalN >= 30 && totalConv === 0) add({ id: 'conversions', title: 'Conversions are recorded', status: 'fail', detail: `${totalN} exposed users, 0 conversions${names.length && !names.includes(cfg.metric.event) ? `; "${cfg.metric.event}" was never received` : ''}`, fix: `call trackEvent('${cfg.metric.event}') at the moment of conversion, with the SAME identifier used for getExperimentFlag` });
  else if (totalN < 30) add({ id: 'conversions', title: 'Conversions are recorded', status: 'skip', detail: `need ≥ 30 exposures (have ${totalN})` });
  else add({ id: 'conversions', title: 'Conversions are recorded', status: 'pass', detail: keys.map((k) => `${k} ${conv(k)}/${n(k)} (${((conv(k) / Math.max(1, n(k))) * 100).toFixed(1)}%)`).join(' · ') });

  // Mistake 1: unstable id. Probe the running app like a visitor.
  if (probe) {
    try {
      const first = await visit();
      if (!first.variant) {
        add({ id: 'identity', title: 'Visitors keep the same id and variant', status: 'skip', detail: `no data-variant on ${APP_URL}/ (custom app?)` });
      } else if (!first.setCookie) {
        add({ id: 'identity', title: 'Visitors keep the same id and variant', status: 'fail', detail: 'first visit got no fs_uid cookie', fix: 'persist an id for anonymous visitors (cookie / localStorage) before evaluating the flag' });
      } else {
        const seen = [first.variant];
        let reissued = 0;
        for (let i = 0; i < 4; i++) {
          const v = await visit(first.setCookie);
          seen.push(v.variant ?? '?');
          if (v.setCookie && v.setCookie !== first.setCookie) reissued++;
        }
        const stable = new Set(seen).size === 1 && reissued === 0;
        add(stable
          ? { id: 'identity', title: 'Visitors keep the same id and variant', status: 'pass', detail: `5 visits with one cookie → always "${first.variant}" (probe at ${APP_URL})` }
          : { id: 'identity', title: 'Visitors keep the same id and variant', status: 'fail', detail: `5 visits with one cookie → ${seen.join(', ')}${reissued ? `; a new id was issued ${reissued}×` : ''}`, fix: 'reuse the visitor id from the cookie; a fresh random id per request reassigns users every visit' });
      }
    } catch {
      add({ id: 'identity', title: 'Visitors keep the same id and variant', status: 'skip', detail: `app not reachable at ${APP_URL} (start it, or pass --no-probe)` });
    }
  }

  // ── Verdict ───────────────────────────────────────────────────────────
  const broken = checks.some((c) => c.status === 'fail');
  const lines: string[] = [];
  const asOf = res?.as_of ? new Date(res.as_of).toLocaleTimeString() : 'never';
  const best = cfg.variations
    .map((v) => ({ key: v.key, inf: m?.inference?.[v.key] }))
    .filter((x) => x.inf)
    .sort((a, b) => b.inf.chance_to_win - a.inf.chance_to_win)[0];

  let verdict: string;
  if (broken) {
    verdict = 'Fix the ✘ checks first. These results can\'t be trusted yet.';
  } else if (!best || totalN < 100) {
    verdict = checks.some((c) => c.id === 'freshness')
      ? `Results are stale (${totalN} users as of the last refresh). Run doctor again later.`
      : `Not enough data yet (${totalN} users). Keep the test running.`;
  } else {
    const { lift, ci_low, ci_high, chance_to_win } = best.inf;
    const range = `95% interval ${pct(ci_low)} to ${pct(ci_high)}`;
    if (ci_low > 0 && chance_to_win >= 0.95) {
      verdict = `"${best.key}" beats control: ${pct(lift)} ${cfg.metric.name.toLowerCase()} (${range}, ${(chance_to_win * 100).toFixed(1)}% chance to win). Safe to ship "${best.key}".`;
    } else if (ci_high < 0 && chance_to_win <= 0.05) {
      verdict = `Control wins: "${best.key}" is ${pct(lift)} (${range}). Keep control.`;
    } else {
      const pC = conv(cfg.control.key) / Math.max(1, n(cfg.control.key));
      const pV = conv(best.key) / Math.max(1, n(best.key));
      const need = sampleSizePerArm((pC + pV) / 2, Math.abs(pV - pC));
      const more = Number.isFinite(need) ? Math.max(0, need - Math.min(n(cfg.control.key), n(best.key))) : undefined;
      verdict = `No winner yet: "${best.key}" is ${pct(lift)} but the ${range} still includes 0 (${(chance_to_win * 100).toFixed(0)}% chance to win).`
        + (more ? ` If the effect is real, expect to need ~${more.toLocaleString()} more users per variation.`
          : more === 0 ? ' You already have a large sample, so the difference may just be noise.' : ' Keep collecting.');
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ experiment: { id: exp.id, status: exp.status, flag: cfg.flag }, checks, results: { asOf: res?.as_of, refreshed, variants: Object.fromEntries(keys.map((k) => [k, { exposures: n(k), conversions: conv(k) }])), inference: m?.inference ?? null }, verdict }, null, 2));
  } else {
    lines.push(bold(`\nFlagsmith experiment doctor: ${cfg.name}`));
    lines.push(dim(`  flag ${cfg.flag} · metric ${cfg.metric.event} · results as of ${asOf}${refreshed ? '' : ' (refresh limited to once per 5 min)'}\n`));
    for (const c of checks) {
      lines.push(`  ${ICON[c.status]} ${c.title.padEnd(44)} ${dim(c.detail)}`);
      if (c.fix && c.status !== 'pass') lines.push(`      ${'\x1b[36m'}→ ${c.fix}\x1b[0m`);
    }
    lines.push(`\n  ${bold('Verdict:')} ${verdict}\n`);
    const dash = apiUrl().replace(/api\/v1\/$/, '');
    lines.push(dim(`  Dashboard: ${dash}project/${projectId}/environment/${envKey}/experiments/${exp.id}\n`));
    console.log(lines.join('\n'));
  }
  if (broken) process.exitCode = 1;
}

main().catch((e) => { console.error(`\n✗ ${e.message}`); process.exit(1); });
