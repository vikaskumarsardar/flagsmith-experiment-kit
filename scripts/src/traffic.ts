/**
 * npm run traffic [-- --visitors 3000 --rate control=0.10 --rate outcome=0.14 --concurrency 8]
 *
 * Simulated visitors for the demo app, sent over real HTTP so the whole path is exercised:
 * proxy.ts sets the id cookie → the page records an exposure → a click calls /api/convert.
 * Each visitor keeps their own cookie, like a browser. Click probabilities per variant are
 * set here, so the "true" effect is known. Say so wherever you show the results.
 */
import './lib/env.js'; // loads the root .env (APP_URL)

const APP_URL = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');

function parseArgs() {
  const a = process.argv.slice(2);
  const get = (k: string) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const rates: Record<string, number> = { control: 0.1, outcome: 0.14 };
  a.forEach((x, i) => {
    if (x === '--rate') {
      const [k, v] = (a[i + 1] ?? '').split('=');
      if (!k || !v || Number.isNaN(Number(v)) || Number(v) < 0 || Number(v) > 1) {
        throw new Error(`--rate expects key=probability between 0 and 1 (e.g. outcome=0.14), got "${a[i + 1]}"`);
      }
      rates[k] = Number(v);
    }
  });
  const visitors = Number(get('--visitors') ?? 3000);
  const concurrency = Number(get('--concurrency') ?? 8);
  if (!Number.isInteger(visitors) || visitors < 1) throw new Error('--visitors must be a positive integer');
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a positive integer');
  return { visitors, concurrency, rates };
}

async function oneVisitor(rates: Record<string, number>) {
  const page = await fetch(`${APP_URL}/`);
  if (!page.ok) throw new Error(`GET / → ${page.status}`);
  const cookie = page.headers.getSetCookie().find((c) => c.startsWith('fs_uid='))?.split(';')[0];
  const html = await page.text();
  const variant = html.match(/data-variant="([^"]+)"/)?.[1];
  if (!variant) throw new Error('page has no data-variant attribute');
  let converted = false, convertFailed = false;
  if (cookie && Math.random() < (rates[variant] ?? 0)) {
    // A short "think time" before clicking, like a person reading the page.
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 250));
    const res = await fetch(`${APP_URL}/api/convert`, { method: 'POST', headers: { cookie } });
    converted = res.ok;
    convertFailed = !res.ok;
  }
  return { variant, converted, convertFailed, hadCookie: Boolean(cookie) };
}

async function main() {
  const { visitors, concurrency, rates } = parseArgs();
  try { await fetch(APP_URL, { method: 'HEAD' }); } catch {
    throw new Error(`The app isn't running at ${APP_URL}. Start it with \`npm run dev\` (or set APP_URL).`);
  }
  console.log(`Sending ${visitors} simulated visitors to ${APP_URL} (click rates: ${Object.entries(rates).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(', ')})`);

  const stats: Record<string, { visitors: number; clicks: number }> = {};
  let next = 0, done = 0, errors = 0, noCookie = 0, convertFailures = 0;
  const started = Date.now();
  const worker = async () => {
    while (next < visitors) {
      next++; // claim a slot (single-threaded, so no race between check and increment)
      try {
        const r = await oneVisitor(rates);
        stats[r.variant] ??= { visitors: 0, clicks: 0 };
        stats[r.variant].visitors++;
        if (r.converted) stats[r.variant].clicks++;
        if (!r.hadCookie) noCookie++;
        if (r.convertFailed) convertFailures++;
        done++;
      } catch (e) {
        errors++;
        if (errors <= 3) console.error(`  visitor failed: ${(e as Error).message}`);
      }
      if ((done + errors) % 100 === 0) process.stdout.write(`  ${done + errors}/${visitors}\n`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(1)}s. What the simulated visitors did:`);
  for (const [k, s] of Object.entries(stats)) {
    console.log(`  ${k.padEnd(10)} ${String(s.visitors).padStart(5)} visitors  ${String(s.clicks).padStart(4)} clicks  (${((s.clicks / s.visitors) * 100).toFixed(1)}%)`);
  }
  if (noCookie) console.log(`  ! ${noCookie} visitors got no fs_uid cookie`);
  if (errors) console.log(`  ! ${errors} visitors failed to load the page`);
  if (convertFailures) console.log(`  ! ${convertFailures} clicks were rejected by /api/convert (they're counted as no-click above)`);
  console.log('\nThe app flushes events every 2 s. Wait a few seconds, then run `npm run doctor`.');
}

main().catch((e) => { console.error(`✗ ${e.message}`); process.exit(1); });
