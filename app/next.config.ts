import type { NextConfig } from 'next';
import { loadEnvConfig } from '@next/env';
import path from 'node:path';

// One .env for the whole kit, at the repo root. Next has already loaded (and cached) env
// for app/, so forceReload is needed for the root files to apply.
const root = path.resolve(__dirname, '..');
loadEnvConfig(root, process.env.NODE_ENV !== 'production', undefined, true);

const nextConfig: NextConfig = {
  turbopack: {
    // Lets the app import ../experiment.config.ts and ../shared/*.
    root,
    // Tailwind CSS v4 via its Turbopack loader, scanning this app's files for classes.
    rules: {
      '*.css': {
        loaders: [{ loader: '@tailwindcss/turbopack', options: { base: __dirname } }],
        as: '*.css',
      },
    },
  },
  // Our server SDK should run as a normal Node package, not be bundled.
  serverExternalPackages: ['@flagsmith/nodejs'],
};

export default nextConfig;
