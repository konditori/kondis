import { defineConfig } from 'vitest/config';

const serverUrl = process.env.KONDIS_E2E_SERVER_URL ?? 'http://127.0.0.1:2295/api/v1';

process.env.KONDIS_E2E_SERVER_URL = serverUrl;

// skip `docker compose up` if `mise e2e-env` is already running
const globalSetup: string[] = [];
try {
  await fetch(`${serverUrl}/ping`);
} catch {
  globalSetup.push('src/docker-compose.ts');
}

export default defineConfig({
  resolve: {
    alias: {
      'src/': new URL('./src/', import.meta.url).pathname,
    },
  },
  test: {
    name: 'e2e:server',
    retry: process.env.CI ? 4 : 0,
    include: ['src/specs/server/**/*.e2e-spec.ts'],
    setupFiles: ['src/utils.ts'],
    globalSetup,
    testTimeout: 30_000,
    pool: 'threads',
    maxWorkers: 1,
    isolate: false,
  },
});
