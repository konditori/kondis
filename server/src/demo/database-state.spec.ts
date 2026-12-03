import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createDemoDatabaseGate,
  DEMO_DATABASE_STALLED_AFTER_MS,
  demoDatabaseUnavailableResponse,
} from 'src/demo/database-readiness';
import {
  DemoDatabaseState,
  handleDemoDatabaseControl,
  type DemoDatabaseSlotState,
  type DemoDatabaseStateNamespaceBinding,
} from 'src/demo/database-state';

const createNamespace = () => {
  const values = new Map<string, DemoDatabaseSlotState>();
  const object = new DemoDatabaseState({
    storage: {
      get: <T>(key: string) => Promise.resolve(values.get(key) as T | undefined),
      put: (key, value) => {
        values.set(key, value);
        return Promise.resolve();
      },
    },
  });
  const fetch = vi.fn((request: Request | string, init?: RequestInit) => object.fetch(new Request(request, init)));
  const namespace: DemoDatabaseStateNamespaceBinding = {
    idFromName: (name) => name,
    get: () => ({ fetch }),
  };
  return { namespace, fetch, values };
};

describe('DemoDatabaseState', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the first not-ready time until the slot becomes ready', async () => {
    const { namespace } = createNamespace();
    const object = namespace.get(namespace.idFromName('x'));

    const first = await object.fetch('https://demo-database-state.internal/primary/not-ready', { method: 'POST' });
    vi.setSystemTime(2_000_000);
    const second = await object.fetch('https://demo-database-state.internal/primary/not-ready', { method: 'POST' });
    const ready = await object.fetch('https://demo-database-state.internal/primary/ready', { method: 'POST' });

    expect(await first.json()).toEqual({ status: 'seeding', since: 1_000_000 });
    expect(await second.json()).toEqual({ status: 'seeding', since: 1_000_000 });
    expect(await ready.json()).toEqual({ status: 'ready', since: 2_000_000 });
  });

  it('restarts the clock when seeding starts', async () => {
    const { namespace } = createNamespace();
    const object = namespace.get(namespace.idFromName('x'));

    await object.fetch('https://demo-database-state.internal/primary/not-ready', { method: 'POST' });
    vi.setSystemTime(2_000_000);
    const seeding = await object.fetch('https://demo-database-state.internal/primary/seeding', { method: 'POST' });

    expect(await seeding.json()).toEqual({ status: 'seeding', since: 2_000_000 });
  });

  it('rejects unknown slots, actions, and methods', async () => {
    const { namespace } = createNamespace();
    const object = namespace.get(namespace.idFromName('x'));
    const statuses = await Promise.all([
      object.fetch('https://demo-database-state.internal/blue/ready', { method: 'POST' }),
      object.fetch('https://demo-database-state.internal/primary/drop', { method: 'POST' }),
      object.fetch('https://demo-database-state.internal/primary/ready'),
    ]);

    expect(statuses.map(({ status }) => status)).toEqual([404, 404, 404]);
  });
});

describe('handleDemoDatabaseControl', () => {
  it('ignores requests outside the control prefix', async () => {
    const { namespace, fetch } = createNamespace();

    await expect(
      handleDemoDatabaseControl(new Request('https://preview.test/api/v1/auth/me', { method: 'POST' }), namespace),
    ).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('records that seeding started', async () => {
    const { namespace, values } = createNamespace();

    const response = await handleDemoDatabaseControl(
      new Request('https://preview.test/__demo/database/primary/seeding', { method: 'POST' }),
      namespace,
    );

    expect(response?.status).toBe(200);
    expect(values.get('demo-database-slot-v1:primary')).toEqual({ status: 'seeding', since: expect.any(Number) });
  });

  it('lets callers mark only the start of seeding', async () => {
    const { namespace, fetch } = createNamespace();

    for (const [path, method] of [
      ['/__demo/database/primary/ready', 'POST'],
      ['/__demo/database/primary/seeding', 'GET'],
      ['/__demo/database/blue/seeding', 'POST'],
      ['/__demo/database/primary/seeding/extra', 'POST'],
    ]) {
      const response = await handleDemoDatabaseControl(
        new Request(`https://preview.test${path}`, { method }),
        namespace,
      );
      expect(response?.status).toBe(404);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('createDemoDatabaseGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits until the database is seeded and reports a stall after 15 minutes', async () => {
    const { namespace } = createNamespace();
    const probe = vi.fn().mockResolvedValue(false);
    const gate = createDemoDatabaseGate({ slot: 'primary', probe, state: namespace });

    await expect(gate()).resolves.toEqual({ ready: false, stalled: false, since: 1_000_000 });
    vi.setSystemTime(1_000_000 + DEMO_DATABASE_STALLED_AFTER_MS + 1);
    await expect(gate()).resolves.toEqual({ ready: false, stalled: true, since: 1_000_000 });
  });

  it('caches readiness and records it once', async () => {
    const { namespace, fetch, values } = createNamespace();
    const probe = vi.fn().mockResolvedValue(true);
    const gate = createDemoDatabaseGate({ slot: 'primary', probe, state: namespace });

    await expect(gate()).resolves.toEqual({ ready: true });
    await expect(gate()).resolves.toEqual({ ready: true });
    vi.advanceTimersByTime(31_000);
    await expect(gate()).resolves.toEqual({ ready: true });

    expect(probe).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(values.get('demo-database-slot-v1:primary')).toEqual({ status: 'ready', since: 1_000_000 });
  });

  it('notices a re-seed once the cache expires', async () => {
    const { namespace } = createNamespace();
    const probe = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const gate = createDemoDatabaseGate({ slot: 'primary', probe, state: namespace });

    await gate();
    vi.advanceTimersByTime(31_000);

    await expect(gate()).resolves.toEqual({ ready: false, stalled: false, since: 1_031_000 });
  });

  it('still answers when the state cannot be recorded', async () => {
    const namespace: DemoDatabaseStateNamespaceBinding = {
      idFromName: (name) => name,
      get: () => ({ fetch: vi.fn().mockRejectedValue(new Error('unavailable')) }),
    };
    const gate = createDemoDatabaseGate({ slot: 'primary', probe: vi.fn().mockResolvedValue(false), state: namespace });

    await expect(gate()).resolves.toEqual({ ready: false, stalled: false, since: 1_000_000 });
  });
});

describe('demoDatabaseUnavailableResponse', () => {
  it('shows a refreshing page to browsers', async () => {
    const response = demoDatabaseUnavailableResponse(
      new Request('https://preview.test/', { headers: { accept: 'text/html' } }),
      { ready: false, stalled: false, since: Date.now() },
    );

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('Setting up the demo');
  });

  it('returns JSON to API clients', async () => {
    const response = demoDatabaseUnavailableResponse(new Request('https://preview.test/api/v1/auth/me'), {
      ready: false,
      stalled: true,
      since: Date.now() - DEMO_DATABASE_STALLED_AFTER_MS - 60_000,
    });

    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('10');
    expect(await response.json()).toMatchObject({ statusCode: 503, status: 'stalled' });
  });
});
