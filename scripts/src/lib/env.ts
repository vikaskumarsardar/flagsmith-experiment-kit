import { config } from 'dotenv';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const ENV_PATH = resolve(ROOT, '.env');

config({ path: ENV_PATH, quiet: true });

export function env(name: string, fallback?: string): string {
  const v = process.env[name] || fallback;
  if (!v) throw new Error(`Missing ${name} in .env. Did you run \`npm run bootstrap\`?`);
  return v;
}

export const apiUrl = () => env('FLAGSMITH_API_URL', 'http://localhost:8000/api/v1/').replace(/\/?$/, '/');

/** Set or replace KEY=value lines in .env, keeping everything else. */
export function writeEnv(values: Record<string, string>): void {
  let text = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : '';
  for (const [k, v] of Object.entries(values)) {
    if (!/^[A-Z0-9_]+$/.test(k)) throw new Error(`Bad env key: ${k}`);
    const line = `${k}=${/[\s#"'$]/.test(v) ? JSON.stringify(v) : v}`;
    const re = new RegExp(`^${k}=.*$`, 'm');
    text = re.test(text) ? text.replace(re, () => line) : `${text.replace(/\n?$/, '\n')}${line}\n`;
    process.env[k] = v;
  }
  writeFileSync(ENV_PATH, text);
}
