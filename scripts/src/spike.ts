/**
 * S2 spike: prove exposures + conversions reach self-hosted Flagsmith.
 * Usage: npx tsx src/spike.ts <flag> <event> [users ≤ 400]
 * Exits non-zero if Flagsmith did not accept the events (the SDK hides send errors).
 */
import { createFlagsmith } from './lib/flagsmith.js';

const [flag = 'spike_cta', event = 'spike_clicked', nArg = '400'] = process.argv.slice(2);
const n = Number(nArg);
if (!Number.isInteger(n) || n < 1 || n > 400) throw new Error(`users must be an integer 1–400, got "${nArg}"`);

const { client: fs, stats } = createFlagsmith();

const counts: Record<string, { seen: number; converted: number }> = {};
let notEnrolled = 0, sent = 0;
for (let i = 0; i < n; i++) {
  const id = `spike-user-${i}`;
  const f = await fs.getExperimentFlag(flag, id);
  // DefaultFlag (flag missing / Flagsmith down) has no experiment info.
  const variant = 'variant' in f && f.experiment?.inExperiment ? f.variant : undefined;
  if (!variant) { notEnrolled++; continue; }
  counts[variant] ??= { seen: 0, converted: 0 };
  counts[variant].seen++; sent++;
  if (Math.random() < (variant === 'control' ? 0.2 : 0.4)) {
    fs.trackEvent(event, { identifier: id });
    counts[variant].converted++; sent++;
  }
}
await fs.close();
console.log(counts, notEnrolled ? `(${notEnrolled} not enrolled: is the experiment running?)` : '');
console.log(`events: ${stats.accepted} accepted by Flagsmith in ${stats.batches} batch(es); tracked ≈ ${sent}`);
if (stats.failed.length || (sent > 0 && stats.accepted === 0)) {
  console.error('✗ Events did not reach Flagsmith:', stats.failed.slice(0, 3));
  process.exit(1);
}
