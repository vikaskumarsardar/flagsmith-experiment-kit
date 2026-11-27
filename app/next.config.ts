import type { NextConfig } from 'next';
import { loadEnvConfig } from '@next/env';
import path from 'node:path';

// One .env for the whole kit, at the repo root. Next has already loaded (and cached) env
// for app/, so forceReload is needed for the root files to apply.
const root = path.resolve(__dirname, '..');
loadEnvConfig(root, process.env.NODE_ENV !== 'production', undefined, true);

const nextConfig: NextConfig = {
  // Lets the app import ../experiment.config.ts and ../shared/*.
  turbopack: { root },
  // Our server SDK should run as a normal Node package, not be bundled.
  serverExternalPackages: ['@flagsmith/nodejs'],
};

export default nextConfig;
