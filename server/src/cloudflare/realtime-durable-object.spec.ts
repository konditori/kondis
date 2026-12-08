import { describe, expect, it, vi } from 'vitest';

import { RealtimeDurableObject } from 'src/cloudflare/realtime-durable-object';
import { LiveActivityProgressEventStatus, UserRole } from 'src/enum';
import { DurableObjectRealtimeRepository } from 'src/repositories/cloudflare/durable-object-realtime.repository';

const database = vi.hoisted(() => {
  const state = { ownerId: 'owner-id', followerIds: [] as string[] };
  const selectFrom = (table: string) => {
    const builder = {
      select: () => builder,
      where: () => builder,
      executeTakeFirst: () => Promise.resolve(table === 'activity' ? { user_id: state.ownerId } : undefined),
      execute: () =>
        Promise.resolve(table === 'user_follow' ? state.followerIds.map((follower_id) => ({ follower_id })) : []),
    };
    return builder;
  };
  return Object.assign(state, { db: { selectFrom } });
});

vi.mock('src/db/worker-postgres', async (importOriginal) => ({
  ...(await importOriginal<typeof import('src/db/worker-postgres')>()),
  createWorkerDatabase: () => ({ db: database.db, close: () => Promise.resolve() }),
}));

const attachment = (role: UserRole.User | UserRole.Admin, sessionId = 'session-id') => ({
  role,
  sessionId,
  userId: role === UserRole.User ? 'user-id' : null,
  sessionExpiresAt: Date.now() + 60_000,
  activityIds: [],
  authorizationAttempts: 0,
});

const socket = (value: ReturnType<typeof attachment>) => {
  let current = value;
  return {
    close: vi.fn(),
    deserializeAttachment: () => current,
    send: vi.fn(),
    serializeAttachment: (next: typeof current) => {
      current = next;
    },
  } as unknown as WebSocket & { deserializeAttachment: () => typeof current };
};

describe('DurableObjectRealtimeRepository', () => {
  it('publishes events through the namespace', async () => {
    let published: Request | undefined;
    const fetch = vi.fn((request: Request | string, init?: RequestInit) => {
      published = request instanceof Request ? request : new Request(request, init);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    const namespace = {
      idFromName: vi.fn(() => 'global-id'),
      get: vi.fn(() => ({ fetch })),
    };
    const adapter = new DurableObjectRealtimeRepository(namespace);

    await adapter.emit('JobUpdated');

    expect(namespace.idFromName).toHaveBeenCalledWith('global');
    expect(fetch).toHaveBeenCalledOnce();
    await expect(published?.json()).resolves.toEqual({ type: 'job.updated' });
  });

  it('swallows delivery failures so database mutations remain successful', async () => {
    const namespace = {
      idFromName: () => 'global-id',
      get: () => ({ fetch: vi.fn(() => Promise.reject(new Error('unavailable'))) }),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(new DurableObjectRealtimeRepository(namespace).emit('JobUpdated')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe(RealtimeDurableObject.name, () => {
  it('accepts authenticated WebSocket upgrades through the Durable Object', async () => {
    const serverSocket = socket(attachment(UserRole.User));
    const clientSocket = {} as WebSocket;
    const state = {
      acceptWebSocket: vi.fn(),
      getWebSockets: () => [],
      storage: { setAlarm: vi.fn() },
    };
    vi.stubGlobal(
      'WebSocketPair',
      class {
        0 = clientSocket;
        1 = serverSocket;
      },
    );
    vi.stubGlobal(
      'Response',
      class {
        status: number;

        constructor(_body: unknown, init?: { status?: number }) {
          this.status = init?.status ?? 200;
        }
      },
    );

    const response = await new RealtimeDurableObject(state as never, {}).fetch(
      new Request(
        'https://realtime.internal/connect?scope=activity-events&sessionId=session-id&userId=user-id&sessionExpiresAt=4102444800000',
        { headers: { Upgrade: 'websocket' } },
      ),
    );

    expect(response.status).toBe(101);
    expect(state.acceptWebSocket).toHaveBeenCalledWith(serverSocket);
    expect(serverSocket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'connected' }));
    vi.unstubAllGlobals();
  });

  it('routes job events only to admin sockets and rejects malformed publications', async () => {
    const admin = socket(attachment(UserRole.Admin));
    const user = socket(attachment(UserRole.User));
    const state = {
      acceptWebSocket: vi.fn(),
      getWebSockets: () => [admin, user],
      storage: { setAlarm: vi.fn() },
    };
    const hub = new RealtimeDurableObject(state as never, {});

    await expect(
      hub.fetch(
        new Request('https://realtime.internal/publish', {
          method: 'POST',
          body: JSON.stringify({ type: 'job.updated' }),
        }),
      ),
    ).resolves.toMatchObject({ status: 204 });
    expect(admin.send).toHaveBeenCalledWith(JSON.stringify({ type: 'job.updated' }));
    expect(user.send).not.toHaveBeenCalled();

    await expect(
      hub.fetch(new Request('https://realtime.internal/publish', { method: 'POST', body: '{}' })),
    ).resolves.toMatchObject({ status: 400 });
  });

  it('routes live activity updates only to the activity owner', async () => {
    const owner = socket(attachment(UserRole.User));
    const otherUser = socket({ ...attachment(UserRole.User), userId: 'other-user-id' });
    const state = {
      acceptWebSocket: vi.fn(),
      getWebSockets: () => [owner, otherUser],
      storage: { setAlarm: vi.fn() },
    };
    const hub = new RealtimeDurableObject(state as never, {});
    const event = {
      type: 'live-activity.updated',
      userId: 'user-id',
      activity: {
        id: 'activity-id',
        status: LiveActivityProgressEventStatus.Recording,
        elapsedSeconds: 1,
        distanceMeters: 4.7,
        lastSequence: 1,
        recordedAt: '2026-09-08T12:00:01.000Z',
        position: [18.07, 59.33],
      },
    };

    await expect(
      hub.fetch(
        new Request('https://realtime.internal/publish', {
          method: 'POST',
          body: JSON.stringify(event),
        }),
      ),
    ).resolves.toMatchObject({ status: 204 });

    expect(owner.send).toHaveBeenCalledWith(JSON.stringify(event));
    expect(otherUser.send).not.toHaveBeenCalled();
  });

  it('stops delivering activity events to a subscribed socket once its user is no longer a recipient', async () => {
    const viewer = socket({ ...attachment(UserRole.User), activityIds: ['activity-id'] as never[] });
    const state = {
      acceptWebSocket: vi.fn(),
      getWebSockets: () => [viewer],
      storage: { setAlarm: vi.fn() },
    };
    const hub = new RealtimeDurableObject(state as never, { KONDIS_DATABASE_URL: 'postgres://realtime.test/kondis' });
    const events = [
      { type: 'activity.comment.deleted', activity: { id: 'activity-id' }, commentId: 'comment-id' },
      { type: 'activity.like.updated', activity: { id: 'activity-id', likeCount: 2 } },
      { type: 'activity.best-efforts.available', activity: { id: 'activity-id', bestEfforts: [] } },
      { type: 'activity.updated', activity: { id: 'activity-id', name: 'Morning run' } },
    ];
    const publishAll = async () => {
      for (const event of events) {
        await expect(
          hub.fetch(new Request('https://realtime.internal/publish', { method: 'POST', body: JSON.stringify(event) })),
        ).resolves.toMatchObject({ status: 204 });
      }
    };

    database.followerIds = ['user-id'];
    await publishAll();
    expect(viewer.send).toHaveBeenCalledTimes(events.length);

    // The owner blocked or removed the viewer, so the follower query no longer returns them.
    database.followerIds = [];
    await publishAll();

    expect(viewer.send).toHaveBeenCalledTimes(events.length);
  });
});
