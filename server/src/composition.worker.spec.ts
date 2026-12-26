import { describe, expect, it, vi } from 'vitest';

import { createWorkerInvocationComposition, type WorkerBindings } from 'src/composition.worker';

vi.mock('src/db/worker-postgres', () => ({
  workerDatabaseUrl: () => 'postgres://unused',
  createWorkerDatabase: () => ({ db: {}, close: () => Promise.resolve() }),
}));

const configFor = (env: WorkerBindings) => {
  const { trustProxyHeaders, runsOnCloudflare } = createWorkerInvocationComposition(env).config;
  return { trustProxyHeaders, runsOnCloudflare };
};

describe(createWorkerInvocationComposition.name, () => {
  it('trusts CF-Connecting-IP on Cloudflare without any setting, and never on a self-hosted server', () => {
    const selfHosted = { IMAGE_PROCESSOR: { fetch: () => Promise.resolve(new Response()) } };

    expect(configFor({})).toEqual({ trustProxyHeaders: true, runsOnCloudflare: true });
    expect(configFor(selfHosted)).toEqual({ trustProxyHeaders: false, runsOnCloudflare: false });
    expect(configFor({ ...selfHosted, KONDIS_TRUST_PROXY_HEADERS: 'true' })).toEqual({
      trustProxyHeaders: true,
      runsOnCloudflare: false,
    });
  });
});
