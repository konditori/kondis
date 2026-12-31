import { afterEach, describe, expect, it, vi } from 'vitest';

import { aargau } from 'src/demo/demo-routes';
import { DEMO_LIVE_INGESTION_HOST, DEMO_LIVE_INGESTION_PATH, DemoLiveTracker } from 'src/demo/live-durable-object';

const CLIENT_SESSION_ID = '00000000-0000-4000-8000-000000000099';

const accept = (_request: Request | string, _init?: RequestInit) =>
  Promise.resolve(new Response(null, { status: 201 }));

const createTracker = (startedAt?: number, fetch = vi.fn(accept)) => {
  const stored = new Map<string, unknown>();
  if (startedAt !== undefined) {
    stored.set('demo-live-tracker-started-at-v2', startedAt);
    stored.set('demo-live-tracker-client-session-id-v2', CLIENT_SESSION_ID);
  }
  const storage = {
    get: (key: string) => Promise.resolve(stored.get(key)),
    put: vi.fn((key: string, value: unknown) => Promise.resolve(void stored.set(key, value))),
    delete: vi.fn((key: string) => Promise.resolve(stored.delete(key))),
    setAlarm: vi.fn(() => Promise.resolve()),
  };
  const tracker = new DemoLiveTracker({ storage } as never, { DEMO_LIVE_INGESTION: { fetch } });
  return { fetch, storage, tracker };
};

const activation = () => new Request('https://demo-live-tracker.internal/activate', { method: 'POST' });

describe(DemoLiveTracker.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('simulates an Android device by ingesting one GPS point and scheduling the next tick', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T12:00:00.000Z'));
    const { fetch, storage, tracker } = createTracker();

    const response = await tracker.fetch(activation());

    expect(response.status).toBe(204);
    expect(storage.put).toHaveBeenCalledTimes(2);
    const request = fetch.mock.calls[0]![0] as unknown as Request;
    expect(request.url).toBe(`https://${DEMO_LIVE_INGESTION_HOST}${DEMO_LIVE_INGESTION_PATH}`);
    expect(request.method).toBe('POST');
    const payload = await request.json();
    expect(Date.parse(payload.startedAt as string)).toBe(Date.now());
    expect(payload).toMatchObject({
      clientSessionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      sport: 'ride',
      elapsedSeconds: 0,
      distanceMeters: 0,
      points: [
        expect.objectContaining({
          sequence: expect.any(Number),
          latitude: expect.any(Number),
          longitude: expect.any(Number),
          altitude: expect.any(Number),
          accuracyMeters: 5,
        }),
      ],
    });
    expect((payload.points as [{ sequence: number }])[0].sequence).toBe(1);
    expect(storage.setAlarm).toHaveBeenCalledWith(Date.now() + 10_000);
  });

  it('uploads the next point after each alarm, however many viewers ask in between', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-09-08T12:00:00.000Z');
    vi.setSystemTime(new Date(startedAt.getTime() + 1_000_000));
    const { fetch, storage, tracker } = createTracker(startedAt.getTime());

    await tracker.fetch(activation());
    await tracker.fetch(activation());
    vi.setSystemTime(new Date(startedAt.getTime() + 1_010_000));
    await tracker.alarm();

    expect(fetch).toHaveBeenCalledTimes(3);
    const firstRequest = fetch.mock.calls[0]![0] as unknown as Request;
    const request = fetch.mock.calls[2]![0] as unknown as Request;
    const firstPayload = await firstRequest.json();
    const secondPayload = await request.json();
    expect(secondPayload.clientSessionId).toBe(firstPayload.clientSessionId);
    expect(secondPayload).toMatchObject({
      elapsedSeconds: 1010,
      distanceMeters: expect.any(Number),
    });
    expect((secondPayload.points as { sequence: number }[]).at(-1)?.sequence).toBe(102);
    expect(secondPayload.distanceMeters).toBeGreaterThan(firstPayload.distanceMeters);
    expect(storage.setAlarm).toHaveBeenCalledTimes(3);
  });

  it('schedules from the simulated clock instead of adding latency to each interval', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-09-08T12:00:00.000Z');
    vi.setSystemTime(startedAt);
    const fetch = vi.fn(() => {
      vi.setSystemTime(new Date(startedAt.getTime() + 695));
      return Promise.resolve(new Response(null, { status: 201 }));
    });
    const { storage, tracker } = createTracker(startedAt.getTime(), fetch);

    await tracker.fetch(activation());

    expect(storage.setAlarm).toHaveBeenCalledWith(startedAt.getTime() + 10_000);
  });

  it('resets the simulator after the final point and schedules a new run', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-09-08T12:00:00.000Z');
    const finishedAt = startedAt.getTime() + (aargau.length - 1) * 10_000;
    vi.setSystemTime(finishedAt);
    const { fetch, storage, tracker } = createTracker(startedAt.getTime());

    await tracker.alarm();

    expect(fetch).toHaveBeenCalledOnce();
    const finishedPayload = await (fetch.mock.calls[0]![0] as Request).clone().json();
    expect(finishedPayload).toMatchObject({
      finished: true,
    });
    expect((finishedPayload.points as { sequence: number }[]).at(-1)?.sequence).toBe(aargau.length);
    expect(storage.delete).toHaveBeenCalledWith('demo-live-tracker-started-at-v2');
    expect(storage.delete).toHaveBeenCalledWith('demo-live-tracker-client-session-id-v2');
    expect(storage.setAlarm).toHaveBeenCalledWith(Date.now() + 10_000);

    vi.setSystemTime(finishedAt + 10_000);
    await tracker.alarm();

    expect(fetch).toHaveBeenCalledTimes(2);
    const restartedPayload = await (fetch.mock.calls[1]![0] as Request).clone().json();
    expect(restartedPayload).toMatchObject({ finished: false, points: [{ sequence: 1 }, { sequence: 2 }] });
    expect(restartedPayload.clientSessionId).not.toBe(CLIENT_SESSION_ID);
  });
});
