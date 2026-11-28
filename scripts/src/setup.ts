/**
 * npm run setup [-- --yes]
 * Creates the flag, variations, metric and experiment described in experiment.config.ts,
 * then starts the experiment. Shows the plan and asks before changing anything.
 * Safe to run again: existing pieces are reused, nothing is duplicated.
 */
import { createInterface } from 'node:readline/promises';
import { experiment as cfg } from '../../experiment.config.js';
import { Api } from './lib/api.js';
import { apiUrl, env } from './lib/env.js';
import * as c from './lib/term.js';

type Step = { say: string; run: () => Promise<void> };

function validateConfig() {
  const errors: string[] = [];
  if (!/^[a-z0-9_]+$/.test(cfg.flag)) errors.push(`flag "${cfg.flag}" must be lowercase letters, digits and _`);
  const keys = cfg.variations.map((v) => v.key);
  if (!keys.length) errors.push('add at least one variation besides control');
  if (new Set(keys).size !== keys.length) errors.push('variation keys must be unique');
  if (keys.includes(cfg.control.key)) errors.push(`"${cfg.control.key}" is reserved for control`);
  for (const v of cfg.variations) {
    if (!Number.isInteger(v.weight) || v.weight < 1) errors.push(`variation ${v.key}: weight must be a whole number ≥ 1 (got ${v.weight})`);
  }
  const total = cfg.variations.reduce((t, v) => t + v.weight, 0);
  if (total >= 100) errors.push(`variation weights add up to ${total}%; they must stay below 100 (control gets the rest)`);
  if (!Number.isInteger(cfg.rolloutPercentage) || cfg.rolloutPercentage < 1 || cfg.rolloutPercentage > 100) errors.push('rolloutPercentage must be a whole number 1–100');
  if (cfg.metric.event.startsWith('$')) errors.push('metric event names starting with $ are reserved by Flagsmith');
  if (errors.length) throw new Error(`experiment.config.ts:\n  - ${errors.join('\n  - ')}`);
}

async function main() {
  validateConfig();
  const yes = process.argv.includes('--yes') || process.argv.includes('-y');
  const envKey = env('FLAGSMITH_ENVIRONMENT_KEY');
  const projectId = env('FLAGSMITH_PROJECT_ID');
  const api = Api.withApiKey(env('FLAGSMITH_ORG_API_KEY'));
  const E = `environments/${envKey}`;
  const steps: Step[] = [];
  const notes: string[] = [];

  console.log(c.bold(`\nExperiment: ${cfg.name}`));
  console.log(c.dim(`  flag ${cfg.flag} · control "${cfg.control.value}" · ${cfg.variations.map((v) => `${v.key} "${v.value}" ${v.weight}%`).join(' · ')} · metric ${cfg.metric.event}\n`));

  // 1. Warehouse must be connected or no events are stored.
  const wh = (await api.getAll(`${E}/warehouse-connections/`)).find((w) => w.status === 'connected');
  if (!wh) throw new Error('No connected warehouse in this environment. Run `npm run bootstrap` first.');
  console.log(`  ${c.green('✓')} warehouse "${wh.name}" connected`);

  // 2. Flag (must be multivariate from the start; converting a boolean later invalidates data)
  const features = await api.getAll(`projects/${projectId}/features/?search=${encodeURIComponent(cfg.flag)}`);
  let feature = features.find((f) => f.name === cfg.flag);
  if (feature && feature.type !== 'MULTIVARIATE') {
    throw new Error(`Flag "${cfg.flag}" exists but is ${feature.type}. Experiments need a multivariate flag from the start; use a new flag name.`);
  }
  if (!feature) {
    steps.push({
      say: `create multivariate flag ${c.bold(cfg.flag)} with control value "${cfg.control.value}"`,
      run: async () => {
        feature = await api.post(`projects/${projectId}/features/`, {
          name: cfg.flag, type: 'MULTIVARIATE', initial_value: cfg.control.value, default_enabled: true,
          description: `Experiment: ${cfg.name}`,
        });
        feature.multivariate_options = [];
      },
    });
  } else {
    console.log(`  ${c.green('✓')} flag ${cfg.flag} exists (#${feature.id})`);
    if (feature.initial_value !== cfg.control.value) notes.push(`flag's control value is "${feature.initial_value}", config says "${cfg.control.value}" (left unchanged)`);
  }

  // Existing experiments on this flag (at most one active). Its variations are locked while active.
  const experiments = feature ? (await api.getAll(`${E}/experiments/`)).filter((x) => x.feature?.id === feature.id) : [];
  const active = experiments.find((x) => x.status === 'running' || x.status === 'paused');
  let draft = experiments.find((x) => x.status === 'created');

  // 3. Variations, matched by key
  for (const v of cfg.variations) {
    const existing = feature?.multivariate_options?.find((o: any) => o.key === v.key);
    if (existing) {
      console.log(`  ${c.green('✓')} variation ${v.key} exists`);
      if (existing.string_value !== v.value) notes.push(`variation ${v.key} is "${existing.string_value}", config says "${v.value}" (left unchanged)`);
      continue;
    }
    if (active) {
      notes.push(`variation ${v.key} is in the config but the flag is locked by ${active.status} experiment #${active.id}. End it first, or use a new flag name`);
      continue;
    }
    steps.push({
      say: `add variation ${c.bold(v.key)} = "${v.value}"`,
      run: async () => {
        const opt = await api.post(`projects/${projectId}/features/${feature.id}/mv-options/`, {
          feature: feature.id, type: 'unicode', string_value: v.value, key: v.key, default_percentage_allocation: 0,
        });
        feature.multivariate_options.push(opt);
      },
    });
  }

  // 4. Metric, matched by event name
  const metrics = await api.getAll(`${E}/experiment-metrics/`);
  let metric = metrics.find((m) => m.definition?.event === cfg.metric.event
    && m.aggregation === cfg.metric.aggregation && m.direction === cfg.metric.direction);
  if (metric) console.log(`  ${c.green('✓')} metric "${metric.name}" (${cfg.metric.event}) exists`);
  else {
    steps.push({
      say: `create metric ${c.bold(cfg.metric.name)} (${cfg.metric.aggregation} of "${cfg.metric.event}", ${cfg.metric.direction === 'up' ? 'higher' : 'lower'} is better)`,
      run: async () => {
        metric = await api.post(`${E}/experiment-metrics/`, {
          name: cfg.metric.name, aggregation: cfg.metric.aggregation, direction: cfg.metric.direction,
          definition: { version: 1, event: cfg.metric.event },
        });
      },
    });
  }

  // 5. Experiment: at most one active per flag. Compare an existing one with the config.
  const differences = async (x: any): Promise<string[]> => {
    const d = await api.get(`${E}/experiments/${x.id}/`);
    const diff: string[] = [];
    const r = d.experiment_rollout ?? {};
    if (Number(r.rollout_percentage) !== cfg.rolloutPercentage) diff.push(`rollout ${r.rollout_percentage}% vs config ${cfg.rolloutPercentage}%`);
    const keyOf = new Map<number, string>(feature.multivariate_options.map((o: any) => [o.id, o.key]));
    const live = new Map<string, number>((r.multivariate_feature_state_values ?? []).map((m: any) => [keyOf.get(m.multivariate_feature_option) ?? `#${m.multivariate_feature_option}`, Number(m.percentage_allocation)]));
    for (const v of cfg.variations) if (live.get(v.key) !== v.weight) diff.push(`${v.key} ${live.get(v.key) ?? 'missing'}% vs config ${v.weight}%`);
    for (const k of live.keys()) if (!cfg.variations.some((v) => v.key === k)) diff.push(`extra variation ${k}`);
    const events = (d.metrics ?? []).map((m: any) => metrics.find((x) => x.id === m.metric)?.definition?.event ?? m.metric_name);
    if (!events.includes(cfg.metric.event)) diff.push(`metric events [${events.join(', ')}] vs config "${cfg.metric.event}"`);
    // Same event, but counted differently or with the opposite goal, is drift too.
    const same = (d.metrics ?? []).map((m: any) => metrics.find((x) => x.id === m.metric))
      .find((m: any) => m?.definition?.event === cfg.metric.event);
    if (same && (same.aggregation !== cfg.metric.aggregation || same.direction !== cfg.metric.direction)) {
      diff.push(`metric "${cfg.metric.event}" is ${same.aggregation}, ${same.direction} vs config ${cfg.metric.aggregation}, ${cfg.metric.direction}`);
    }
    return diff;
  };
  if (draft && (await differences(draft)).length) {
    const stale = draft;
    steps.push({ say: `delete draft experiment #${stale.id} (it doesn't match the config)`, run: () => api.req('DELETE', `${E}/experiments/${stale.id}/`) });
    draft = undefined;
  }
  let experimentId: number | undefined = active?.id ?? draft?.id;
  if (active) {
    console.log(`  ${c.green('✓')} experiment #${active.id} "${active.name}" is ${active.status}`);
    for (const d of await differences(active)) notes.push(`running experiment differs from config: ${d}. A running experiment can't be edited; end it and use a new flag name to test something else`);
    if (active.status === 'paused') notes.push('the experiment is paused: everyone sees control. Resume it from the dashboard or with the start/ endpoint.');
  } else {
    if (!draft) {
      steps.push({
        say: `create experiment ${c.bold(cfg.name)}: ${cfg.rolloutPercentage}% of users, ${cfg.variations.map((v) => `${v.key} ${v.weight}%`).join(', ')}, control ${100 - cfg.variations.reduce((t, v) => t + v.weight, 0)}%`,
        run: async () => {
          const byKey = new Map<string, any>(feature.multivariate_options.map((o: any) => [o.key, o]));
          const created = await api.post(`${E}/experiments/`, {
            feature: feature.id, name: cfg.name, hypothesis: cfg.hypothesis,
            metrics: [{ metric: metric.id, expected_direction: cfg.metric.direction === 'up' ? 'increase' : 'decrease' }],
            experiment_rollout: {
              enabled: true,
              rollout_percentage: cfg.rolloutPercentage,
              feature_state_value: { type: 'string', value: cfg.control.value },
              multivariate_feature_state_values: cfg.variations.map((v) => ({
                multivariate_feature_option: byKey.get(v.key).id, percentage_allocation: v.weight,
              })),
            },
          });
          experimentId = created.id;
        },
      });
    }
    steps.push({
      say: `${c.bold('start')} the experiment (locks the flag's variations until it ends)`,
      run: async () => { await api.post(`${E}/experiments/${experimentId}/start/`); },
    });
  }

  for (const n of notes) console.log(`  ${c.yellow('!')} ${n}`);
  const drifted = notes.some((n) => n.startsWith('running experiment differs') || n.includes('is locked by'));

  if (!steps.length && drifted) {
    console.log(`\n${c.yellow('The experiment is running, but not as experiment.config.ts describes (see ! above).')}`);
    process.exitCode = 2;
  } else if (!steps.length) {
    console.log(`\n${c.green('Nothing to do: the experiment is set up.')}`);
  } else {
    console.log(`\n${c.bold('Plan')} (${steps.length} change${steps.length > 1 ? 's' : ''} to Flagsmith at ${apiUrl()}):`);
    steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.say}`));
    if (!yes) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question('\nApply these changes? [y/N] ')).trim().toLowerCase();
      rl.close();
      if (answer !== 'y' && answer !== 'yes') { console.log('Nothing changed.'); return; }
    }
    for (const [i, s] of steps.entries()) {
      await s.run();
      console.log(`  ${c.green('✓')} ${i + 1}. ${s.say}`);
    }
  }

  const dashboard = apiUrl().replace(/api\/v1\/$/, '');
  if (experimentId) console.log(`\nDashboard: ${dashboard}project/${projectId}/environment/${envKey}/experiments/${experimentId}`);
  console.log(`Next: ${c.bold('npm run dev')} to see the app, ${c.bold('npm run traffic')} to simulate visitors, ${c.bold('npm run doctor')} to check the results.`);
}

main().catch((e) => { console.error(`\n${c.red('✗')} ${e.message}`); process.exit(1); });
