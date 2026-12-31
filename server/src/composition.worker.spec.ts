import { describe, expect, it, vi } from 'vitest';

import { createWorkerInvocationComposition, type WorkerBindings } from 'src/composition.worker';
import type { R2BucketBinding } from 'src/repositories/cloudflare/r2-storage.repository';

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

  it('reaches Strava over the binding of the self-hosted server', async () => {
    // A plain request would reach Strava from here.
    const plain = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('not allowed'));
    const STRAVA = { fetch: vi.fn().mockResolvedValue(new Response('<html></html>')) };
    const { stravaService } = createWorkerInvocationComposition({ STRAVA, STORAGE_BUCKET: {} as R2BucketBinding });

    await expect(stravaService!.saveSession('user', 'cookie')).rejects.toThrow('Strava did not accept that cookie');
    expect(STRAVA.fetch).toHaveBeenCalledWith('https://www.strava.com/upload/select', expect.anything());
    expect(plain).not.toHaveBeenCalled();
    plain.mockRestore();
  });
});
