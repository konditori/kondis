import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DISCONNECT_DELAY_MS, RealtimeDurableObject } from 'src/cloudflare/realtime-durable-object';
import { LiveActivityProgressEventStatus, UserRole } from 'src/enum';
import { MAX_PUBLISHED_AUDIENCE, MAX_PUBLISHED_EVENTS, REALTIME_LISTENERS_HEADER } from 'src/realtime/protocol';
import { DurableObjectRealtimeRepository } from 'src/repositories/cloudflare/durable-object-realtime.repository';

const database = vi.hoisted(() => ({
  audience: [] as string[],
  fails: false,
  lookups: 0,
}));

vi.mock('src/db/worker-postgres', async (importOriginal) => ({
  ...(await importOriginal<typeof import('src/db/worker-postgres')>()),
  createWorkerDatabase: () => ({ db: {}, close: () => Promise.resolve() }),
}));

vi.mock('src/realtime/audience', () => ({
  resolveEventAudience: () => {
    database.lookups += 1;
    return database.fails ? Promise.reject(new Error('unavailable')) : Promise.resolve(database.audience);
  },
}));

const DATABASE_ENV = { KONDIS_DATABASE_URL: 'postgres://realtime.test/kondis' };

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

const commentEvent = (type: 'activity.comment.created' | 'activity.comment.updated', authorId: string) => ({
  type,
  activity: { id: 'activity-id' },
  comment: {
    id: 'comment-id',
    body: 'A comment',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    user: { id: authorId, firstName: 'Test', lastName: 'User', avatarUrl: null },
  },
});

const setupPublisher = ({ connected = false, listeners = 0 } = {}) => {
  const published: unknown[] = [];
  const fetch = vi.fn(async (request: Request | string, init?: RequestInit) => {
    published.push(await (request instanceof Request ? request : new Request(request, init)).json());
    return new Response(null, { status: 204, headers: { [REALTIME_LISTENERS_HEADER]: String(listeners) } });
  });
  const namespace = { idFromName: vi.fn(() => 'global-id'), get: vi.fn(() => ({ fetch })) };
  const resolveAudience = vi.fn(() => Promise.resolve(['owner-id', 'follower-id']));
  const listening = { connected };
  const sut = new DurableObjectRealtimeRepository(namespace, resolveAudience, listening);
  return { fetch, listening, namespace, published, resolveAudience, sut };
};

describe('DurableObjectRealtimeRepository', () => {
  const liked = { id: 'activity-id', likeCount: 2 };
  const likedEvent = { type: 'activity.like.updated', activity: liked };

  it('publishes events through the namespace', async () => {
    const { fetch, namespace, published, sut } = setupPublisher();

    await sut.emit('JobUpdated');

    expect(namespace.idFromName).toHaveBeenCalledWith('global');
    expect(fetch).toHaveBeenCalledOnce();
    expect(published).toEqual([{ type: 'job.updated' }]);
  });

  it('swallows delivery failures so database mutations remain successful', async () => {
    const namespace = {
      idFromName: () => 'global-id',
      get: () => ({ fetch: vi.fn(() => Promise.reject(new Error('unavailable'))) }),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(new DurableObjectRealtimeRepository(namespace).emit('JobUpdated')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('looks nothing up while no one listens', async () => {
    const { published, resolveAudience, sut } = setupPublisher();

    await sut.emit('ActivityLikeUpdated', liked);

    expect(resolveAudience).not.toHaveBeenCalled();
    expect(published).toEqual([likedEvent]);
  });

  it('names the audience once the realtime object reports a listener, and stops when they are gone', async () => {
    const { listening, published, resolveAudience, sut } = setupPublisher({ listeners: 1 });

    await sut.emit('ActivityLikeUpdated', liked);
    expect(listening.connected).toBe(true);
    await sut.emit('ActivityLikeUpdated', liked);

    expect(resolveAudience).toHaveBeenCalledExactlyOnceWith(likedEvent);
    expect(published).toEqual([likedEvent, { event: likedEvent, audience: ['owner-id', 'follower-id'] }]);

    const gone = setupPublisher({ connected: true, listeners: 0 });
    await gone.sut.emit('ActivityLikeUpdated', liked);
    expect(gone.listening.connected).toBe(false);
  });

  it('sends an event that has no audience as it is', async () => {
    const { published, resolveAudience, sut } = setupPublisher({ connected: true, listeners: 1 });

    await sut.emit('JobUpdated');
    await sut.emit('NotificationsRead', { userId: 'user-id', readAt: '2026-01-01T00:00:00.000Z' });

    expect(resolveAudience).not.toHaveBeenCalled();
    expect(published).toEqual([
      { type: 'job.updated' },
      { type: 'notifications.read', userId: 'user-id', readAt: '2026-01-01T00:00:00.000Z' },
    ]);
  });

  it('leaves the lookup to the realtime object when its own fails or the audience is too large to send', async () => {
    const { published, resolveAudience, sut } = setupPublisher({ connected: true, listeners: 1 });
    resolveAudience.mockRejectedValueOnce(new Error('unavailable'));
    resolveAudience.mockResolvedValueOnce(
      Array.from({ length: MAX_PUBLISHED_AUDIENCE + 1 }, (_, index) => String(index)),
    );

    await sut.emit('ActivityLikeUpdated', liked);
    await sut.emit('ActivityLikeUpdated', liked);

    expect(published).toEqual([likedEvent, likedEvent]);
  });
});

const like = (likeCount: number) => ({ type: 'activity.like.updated', activity: { id: 'activity-id', likeCount } });

const setupHub = () => {
  const sockets = ['owner-id', 'follower-id', 'stranger-id'].map((userId) =>
    socket({ ...attachment(UserRole.User), userId, activityIds: ['activity-id'] as never[] }),
  );
  const hub = new RealtimeDurableObject(
    { acceptWebSocket: vi.fn(), getWebSockets: () => sockets, storage: { setAlarm: vi.fn() } } as never,
    DATABASE_ENV,
  );
  const publish = (publication: unknown) =>
    hub.fetch(new Request('https://realtime.internal/publish', { method: 'POST', body: JSON.stringify(publication) }));
  return { publish, sockets };
};

describe(RealtimeDurableObject.name, () => {
  beforeEach(() => {
    Object.assign(database, { audience: [], fails: false, lookups: 0 });
  });

  it('closes expired sockets once and wakes next for one that is still open', async () => {
    const open = { ...attachment(UserRole.User), sessionExpiresAt: Date.now() + 60_000 };
    const expired = Object.assign(socket({ ...open, sessionExpiresAt: Date.now() - 1 }), { readyState: 1 });
    vi.mocked(expired.close).mockImplementation(() => {
      expired.readyState = WebSocket.CLOSING;
    });
    const sockets = [expired, Object.assign(socket(open), { readyState: WebSocket.OPEN })];
    const setAlarm = vi.fn();
    const hub = new RealtimeDurableObject({ getWebSockets: () => sockets, storage: { setAlarm } } as never, {});

    await hub.alarm();

    expect(expired.close).toHaveBeenCalledWith(1008, 'Session expired');
    expect(setAlarm).toHaveBeenCalledExactlyOnceWith(open.sessionExpiresAt);
  });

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

  it('drops all sockets a moment after the server asks for it, and closes none itself', async () => {
    vi.useFakeTimers();
    const connected = socket(attachment(UserRole.User));
    const abort = vi.fn();
    const hub = new RealtimeDurableObject({ abort, getWebSockets: () => [connected] } as never, {});

    const response = await hub.fetch(new Request('https://realtime.internal/disconnect', { method: 'POST' }));

    expect(response.status).toBe(204);
    // The server stops taking connections in this time, so that no socket opens after the others were dropped.
    expect(abort).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DISCONNECT_DELAY_MS);
    expect(abort).toHaveBeenCalledOnce();
    expect(connected.close).not.toHaveBeenCalled();
    vi.useRealTimers();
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

  it('sends a list of events in order, each to its own audience', async () => {
    const { publish, sockets } = setupHub();

    await expect(
      publish([
        { event: like(1), audience: ['owner-id', 'follower-id'] },
        { event: like(2), audience: ['owner-id'] },
      ]),
    ).resolves.toMatchObject({ status: 204 });

    const [owner, follower, stranger] = sockets.map(({ send }) =>
      vi.mocked(send).mock.calls.map(([message]) => JSON.parse(message as string) as unknown),
    );
    expect(owner).toEqual([like(1), like(2)]);
    expect(follower).toEqual([like(1)]);
    expect(stranger).toEqual([]);
  });

  it('refuses a list with anything that is not an event, or with too many, and sends none of it', async () => {
    const { publish, sockets } = setupHub();

    await expect(publish([like(1), { nonsense: true }])).resolves.toMatchObject({ status: 400 });
    await expect(publish(Array.from({ length: MAX_PUBLISHED_EVENTS + 1 }, () => like(1)))).resolves.toMatchObject({
      status: 400,
    });
    for (const { send } of sockets) {
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('routes live activity updates only to the activity owner', async () => {
    const owner = socket(attachment(UserRole.User));
    const otherUser = socket({ ...attachment(UserRole.User), userId: 'other-user-id' });
    const state = {
      acceptWebSocket: vi.fn(),
      getWebSockets: () => [owner, otherUser],
      storage: { setAlarm: vi.fn() },
    };
    const hub = new RealtimeDurableObject(state as never, DATABASE_ENV);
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
    expect(database.lookups).toBe(0);
  });

  it('stops delivering activity events to a subscribed socket once its user is no longer a recipient', async () => {
    const viewer = socket({ ...attachment(UserRole.User), activityIds: ['activity-id'] as never[] });
    const state = {
      acceptWebSocket: vi.fn(),
      getWebSockets: () => [viewer],
      storage: { setAlarm: vi.fn() },
    };
    const hub = new RealtimeDurableObject(state as never, DATABASE_ENV);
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

    database.audience = ['owner-id', 'user-id'];
    await publishAll();
    expect(viewer.send).toHaveBeenCalledTimes(events.length);

    // The owner blocked or removed the viewer, so the audience no longer includes them.
    database.audience = ['owner-id'];
    await publishAll();

    expect(viewer.send).toHaveBeenCalledTimes(events.length);
  });

  describe('audience', () => {
    const liked = { type: 'activity.like.updated', activity: { id: 'activity-id', likeCount: 2 } };

    it('looks the audience of a bare event up and delivers to it alone', async () => {
      const {
        publish,
        sockets: [owner, follower, stranger],
      } = setupHub();
      database.audience = ['owner-id', 'follower-id'];
      const event = commentEvent('activity.comment.created', 'follower-id');

      await expect(publish(event)).resolves.toMatchObject({ status: 204 });

      expect(database.lookups).toBe(1);
      expect(owner.send).toHaveBeenCalledWith(JSON.stringify(event));
      expect(follower.send).toHaveBeenCalledWith(JSON.stringify(event));
      expect(stranger.send).not.toHaveBeenCalled();
    });

    it('delivers to the audience a publisher names without a lookup of its own', async () => {
      const {
        publish,
        sockets: [owner, follower, stranger],
      } = setupHub();
      database.audience = ['owner-id', 'follower-id', 'stranger-id'];

      await expect(publish({ event: liked, audience: ['owner-id'] })).resolves.toMatchObject({ status: 204 });

      expect(database.lookups).toBe(0);
      expect(owner.send).toHaveBeenCalledWith(JSON.stringify(liked));
      expect(follower.send).not.toHaveBeenCalled();
      expect(stranger.send).not.toHaveBeenCalled();
    });

    it('ignores recipients named on an event itself', async () => {
      const {
        publish,
        sockets: [owner, , stranger],
      } = setupHub();
      database.audience = ['owner-id'];

      // What the authenticated publish endpoint forwards: an event, whatever else it carries.
      await publish({ ...liked, event: liked, audience: ['stranger-id'] });

      expect(database.lookups).toBe(1);
      expect(owner.send).toHaveBeenCalledOnce();
      expect(stranger.send).not.toHaveBeenCalled();
    });

    it.each([
      ['an event without an audience', { event: { type: 'job.updated' }, audience: ['owner-id'] }],
      ['recipients that are not user ids', { event: liked, audience: [1] }],
      ['no list of recipients', { event: liked }],
      ['an invalid event', { event: { type: 'activity.like.updated' }, audience: ['owner-id'] }],
    ])('rejects a publication with %s', async (_name, publication) => {
      const { publish, sockets } = setupHub();

      await expect(publish(publication)).resolves.toMatchObject({ status: 400 });

      for (const connected of sockets) {
        expect(connected.send).not.toHaveBeenCalled();
      }
    });

    it('delivers an event to no one when the audience lookup fails', async () => {
      const { publish, sockets } = setupHub();
      database.audience = ['owner-id', 'follower-id', 'stranger-id'];
      database.fails = true;

      await expect(publish(commentEvent('activity.comment.created', 'follower-id'))).resolves.toMatchObject({
        status: 204,
      });

      for (const connected of sockets) {
        expect(connected.send).not.toHaveBeenCalled();
      }
    });

    it('rejects comment events without an author', async () => {
      const { publish, sockets } = setupHub();
      const { user: _user, ...comment } = commentEvent('activity.comment.created', 'follower-id').comment;

      await expect(
        publish({ type: 'activity.comment.created', activity: { id: 'activity-id' }, comment }),
      ).resolves.toMatchObject({ status: 400 });
      for (const connected of sockets) {
        expect(connected.send).not.toHaveBeenCalled();
      }
    });

    it('tells the publisher how many sockets are connected', async () => {
      const { publish } = setupHub();
      const empty = new RealtimeDurableObject(
        { acceptWebSocket: vi.fn(), getWebSockets: () => [], storage: { setAlarm: vi.fn() } } as never,
        DATABASE_ENV,
      );

      const listened = await publish({ type: 'job.updated' });
      const unheard = await empty.fetch(
        new Request('https://realtime.internal/publish', { method: 'POST', body: JSON.stringify(liked) }),
      );

      expect(listened.headers.get(REALTIME_LISTENERS_HEADER)).toBe('3');
      expect(unheard.headers.get(REALTIME_LISTENERS_HEADER)).toBe('0');
      expect(database.lookups).toBe(0);
    });
  });
});
