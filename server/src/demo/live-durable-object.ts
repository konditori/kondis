import { aargau } from 'src/demo/demo-routes';
import { ActivityType } from 'src/enum';
import { haversineDistance } from 'src/utils/geo';

const TICK_MS = 10_000;
const STARTED_AT_KEY = 'demo-live-tracker-started-at-v2';
const CLIENT_SESSION_ID_KEY = 'demo-live-tracker-client-session-id-v2';

const DISTANCE_METERS_BY_POINT: number[] = [];
for (let pointIndex = 0; pointIndex < aargau.length; pointIndex += 1) {
  const point = aargau[pointIndex]!;
  const previous = aargau[pointIndex - 1];
  DISTANCE_METERS_BY_POINT.push(
    (DISTANCE_METERS_BY_POINT[pointIndex - 1] ?? 0) +
      (previous === undefined ? 0 : haversineDistance(previous[0], previous[1], point[0], point[1])),
  );
}

export const DEMO_LIVE_TRACKER_NAME = 'demo-runner';
export const DEMO_LIVE_INGESTION_HOST = 'demo-live-ingestion.internal';
export const DEMO_LIVE_INGESTION_PATH = '/api/v1/_internal/demo-live-tracker';

export type DemoLiveTrackerNamespaceBinding = {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => {
    fetch: (request: Request | string, init?: RequestInit) => Promise<Response>;
  };
};

export type DemoLiveIngestionBinding = {
  fetch: (request: Request | string, init?: RequestInit) => Promise<Response>;
};

type DemoLiveTrackerState = {
  storage: {
    get: <T>(key: string) => Promise<T | undefined>;
    put: (key: string, value: number | string) => Promise<void>;
    delete: (key: string) => Promise<boolean>;
    setAlarm: (scheduledTime: number | Date) => Promise<void>;
  };
};

type DemoLiveTrackerEnv = {
  DEMO_LIVE_INGESTION?: DemoLiveIngestionBinding;
};

export class DemoLiveTracker {
  constructor(
    private readonly state: DemoLiveTrackerState,
    private readonly env: DemoLiveTrackerEnv,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/activate' || request.method !== 'POST') {
      return new Response('Not Found', { status: 404 });
    }
    try {
      await this.ingest();
      return new Response(null, { status: 204 });
    } finally {
      await this.scheduleNextTick();
    }
  }

  async alarm(): Promise<void> {
    try {
      await this.ingest();
    } catch (error) {
      console.error('Demo live tracker ingestion failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      // Keep the simulated device alive through transient API failures. Durable
      // Object alarms only retry a finite number of uncaught failures.
      await this.scheduleNextTick();
    }
  }

  private async ingest(): Promise<void> {
    if (!this.env.DEMO_LIVE_INGESTION) {
      throw new Error('DEMO_LIVE_INGESTION is required for the demo live tracker');
    }
    const startedAt = await this.getStartedAt();
    // The ride follows the clock, however many viewers ask for it.
    const elapsedMs = Math.min(Math.max(0, Date.now() - startedAt), (aargau.length - 1) * TICK_MS);
    const pointIndex = Math.floor(elapsedMs / TICK_MS);
    const elapsedSeconds = Math.floor(elapsedMs / 1000);
    const distanceMeters = DISTANCE_METERS_BY_POINT[pointIndex]!;
    const finished = pointIndex === aargau.length - 1;
    const clientSessionId = await this.getClientSessionId();
    const points = aargau.slice(0, pointIndex + 1).map(([pointLatitude, pointLongitude, pointAltitude], index) => ({
      sequence: index + 1,
      recordedAt: new Date(startedAt + index * TICK_MS).toISOString(),
      latitude: pointLatitude,
      longitude: pointLongitude,
      altitude: pointAltitude,
      accuracyMeters: 5,
    }));
    const response = await this.env.DEMO_LIVE_INGESTION.fetch(
      new Request(`https://${DEMO_LIVE_INGESTION_HOST}${DEMO_LIVE_INGESTION_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientSessionId,
          sport: ActivityType.Ride,
          startedAt: new Date(startedAt).toISOString(),
          elapsedSeconds,
          distanceMeters,
          finished,
          points,
        }),
      }),
    );
    if (!response.ok) {
      throw new Error(`Demo live ingestion returned HTTP ${response.status}`);
    }
    if (finished) {
      // The finished activity has been persisted by the ingestion service. Reset
      // the simulator state so the next alarm starts a fresh virtual activity,
      // including a new client session id.
      await this.reset();
    }
  }

  private getStartedAt(): Promise<number> {
    return this.stored(STARTED_AT_KEY, () => Date.now());
  }

  private getClientSessionId(): Promise<string> {
    return this.stored(CLIENT_SESSION_ID_KEY, () => crypto.randomUUID());
  }

  // A Durable Object takes no other event while it waits for its storage, so nothing else can fill the key meanwhile.
  private async stored<T extends number | string>(key: string, initial: () => T): Promise<T> {
    const stored = await this.state.storage.get<T>(key);
    if (stored !== undefined) {
      return stored;
    }
    const value = initial();
    await this.state.storage.put(key, value);
    return value;
  }

  private async reset(): Promise<void> {
    await Promise.all([this.state.storage.delete(STARTED_AT_KEY), this.state.storage.delete(CLIENT_SESSION_ID_KEY)]);
  }

  private async scheduleNextTick(): Promise<void> {
    const startedAt = await this.getStartedAt();
    const now = Date.now();
    const elapsedSeconds = Math.max(0, Math.floor((now - startedAt) / TICK_MS));
    const nextTickAt = startedAt + (elapsedSeconds + 1) * TICK_MS;
    await this.state.storage.setAlarm(Math.max(nextTickAt, now + 1));
  }
}
