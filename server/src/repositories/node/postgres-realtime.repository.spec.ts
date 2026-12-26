import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';

import { describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';

import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import type { SessionRepository } from 'src/repositories/session.repository';
import type { SocialRepository } from 'src/repositories/social.repository';
import type { KondisDatabase } from 'src/types';

const USER_ID = '8300a315-5101-4bbf-8813-6244965ed9b5';
const ACTIVITY_ID = '77d8c0b4-5d9b-44df-8676-8a15abf27d50';
const ACTIVITY_TICKET = 'activity-ticket';

type TestableEventRepository = {
  listener?: EventEmitter;
  activeActivityAuthorizations: number;
  activityAuthorizationAttempts: Map<WebSocket, number>;
  activityAuthorizationQueue: unknown[];
  pendingActivitySubscriptions: Set<WebSocket>;
  socketActivities: Map<WebSocket, Set<string>>;
  socketSessions: Map<WebSocket, string>;
  socketServer?: WebSocketServer;
  socketUsers: Map<WebSocket, string>;
  broadcast(payload: string): Promise<void>;
  recipientsFor(payload: string): Promise<Set<string>>;
  validateSocketSessions(): Promise<void>;
  handleConnection(socket: WebSocket, auth: { jobDashboard: boolean; sessionId: string; userId?: string }): void;
  subscribeToActivity(socket: WebSocket, userId: string, message: string): Promise<void>;
};

type CanViewActivity = (...args: Parameters<SocialRepository['canViewActivity']>) => Promise<unknown>;

const findActiveSessionIds = vi.fn((sessionIds: string[]) => Promise.resolve(new Set(sessionIds)));
const credentials = {
  findEventTicket: () => Promise.resolve({ scope: 'activity-events', sessionId: 'session-id', userId: USER_ID }),
  findActiveSessionIds,
} as unknown as SessionRepository;

const setup = (
  canViewActivity: CanViewActivity = vi.fn(() => Promise.resolve({ id: ACTIVITY_ID, user_id: USER_ID })),
) => {
  const repository = new PostgresRealtimeRepository(
    {} as KondisDatabase,
    { database: {} } as EnvConfigRepository,
    { canViewActivity } as unknown as SocialRepository,
    credentials,
  );
  const testable = repository as unknown as TestableEventRepository;
  const socket = {} as WebSocket;
  const subscriptions = new Set<string>();
  testable.socketActivities.set(socket, subscriptions);
  return { canViewActivity, repository, socket, subscriptions, testable };
};

const OWNER_ID = 'a1f0b5d0-6a43-4bd0-9f43-3e0e1b8c2d10';
const BLOCKED_ID = 'b2e1c6e1-7b54-4ce1-8a54-4f1f2c9d3e21';
const COMMENTER_ID = 'c3f2d7f2-8c65-4df2-9b65-5a2a3d0e4f32';

const commentPayload = (type: 'activity.comment.created' | 'activity.comment.updated', authorId: string) =>
  JSON.stringify({
    type,
    activity: { id: ACTIVITY_ID },
    comment: {
      id: 'd4a3e8a3-9d76-4ea3-8c76-6b3b4e1f5a43',
      body: 'A comment',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      user: { id: authorId, firstName: 'Test', lastName: 'User', avatarUrl: null },
    },
  });

const setupCommentBroadcast = (listBlockRelatedUserIds: (userId: string) => Promise<Set<string>>) => {
  const repository = new PostgresRealtimeRepository(
    {} as KondisDatabase,
    { database: {} } as EnvConfigRepository,
    { listBlockRelatedUserIds } as unknown as SocialRepository,
    credentials,
  );
  const testable = repository as unknown as TestableEventRepository;
  vi.spyOn(testable, 'recipientsFor').mockResolvedValue(new Set([OWNER_ID, BLOCKED_ID, COMMENTER_ID]));
  const sockets = [OWNER_ID, BLOCKED_ID, COMMENTER_ID].map((userId) => {
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
    testable.socketUsers.set(socket, userId);
    testable.socketActivities.set(socket, new Set([ACTIVITY_ID]));
    return socket;
  });
  testable.socketServer = { clients: new Set(sockets) } as unknown as WebSocketServer;
  return { sockets, testable };
};

vi.mock('pg', () => ({
  default: {
    Client: class extends EventEmitter {
      connect(): Promise<void> {
        return Promise.resolve();
      }

      query(): Promise<void> {
        return Promise.resolve();
      }

      end(): Promise<void> {
        return Promise.resolve();
      }
    },
  },
}));

describe(PostgresRealtimeRepository.name, () => {
  it('destroys upgrade sockets for unmatched paths', async () => {
    const server = createServer();
    const repository = new PostgresRealtimeRepository(
      {} as KondisDatabase,
      { database: {} } as EnvConfigRepository,
      {} as SocialRepository,
      credentials,
    );
    const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    await repository.attach(server);

    server.emit('upgrade', { url: '/not-events' }, socket, Buffer.alloc(0));
    // Not a URL that can be read.
    server.emit('upgrade', { url: '//' }, socket, Buffer.alloc(0));

    expect(socket.destroy).toHaveBeenCalledTimes(2);
    await repository.stop();
  });

  it('survives a client that resets its connection while its ticket is checked', async () => {
    const server = createServer();
    const { repository } = setup();
    const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    await repository.attach(server);

    server.emit('upgrade', { url: `/events?ticket=${ACTIVITY_TICKET}` }, socket, Buffer.alloc(0));
    socket.emit('error', new Error('read ECONNRESET'));

    expect(socket.destroy).toHaveBeenCalledOnce();
    await repository.stop();
  });

  it('survives every error of a lost database listener', async () => {
    const { repository, testable } = setup();
    await repository.attach(createServer());
    const { listener } = testable;

    listener!.emit('error', new Error('terminating connection due to administrator command'));
    listener!.emit('error', new Error('Connection terminated unexpectedly'));

    await repository.stop();
  });

  it('closes sockets when their session is revoked', async () => {
    const { testable } = setup();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    testable.socketSessions.set(socket, 'revoked-session');

    await testable.broadcast(JSON.stringify({ type: 'session.revoked', sessionId: 'revoked-session' }));

    expect(socket.close).toHaveBeenCalledWith(1008, 'Session revoked');
  });

  it('stops delivering comment events to a subscribed socket once its user is no longer a recipient', async () => {
    const ownerId = 'd3f0f4b7-2a43-4c5e-9d7a-7a2f1c7e5b10';
    const { socket, subscriptions, testable } = setup();
    const viewer = Object.assign(socket, { readyState: WebSocket.OPEN, send: vi.fn() });
    subscriptions.add(ACTIVITY_ID);
    testable.socketUsers.set(viewer, USER_ID);
    testable.socketServer = { clients: new Set([viewer]) } as unknown as WebSocketServer;
    const recipientsFor = vi
      .spyOn(testable, 'recipientsFor')
      .mockResolvedValueOnce(new Set([ownerId, USER_ID]))
      .mockResolvedValueOnce(new Set([ownerId]));
    const payload = JSON.stringify({
      type: 'activity.comment.deleted',
      activity: { id: ACTIVITY_ID },
      commentId: 'b0f5a9b2-1f7e-4c3c-8a52-2f8d1f5d6c11',
    });

    await testable.broadcast(payload);
    expect(viewer.send).toHaveBeenCalledOnce();

    // The owner blocked or removed the viewer, so the recipient set no longer includes them.
    await testable.broadcast(payload);

    expect(recipientsFor).toHaveBeenCalledTimes(2);
    expect(viewer.send).toHaveBeenCalledOnce();
  });

  it('closes sockets whose database session is no longer active', async () => {
    const { testable } = setup();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    testable.socketSessions.set(socket, 'expired-session');
    findActiveSessionIds.mockResolvedValueOnce(new Set());

    await testable.validateSocketSessions();

    expect(socket.close).toHaveBeenCalledWith(1008, 'Session expired');
  });

  it('keeps a socket that connects while the sessions of the others are checked', async () => {
    const { testable } = setup();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    testable.socketSessions.set({ close: vi.fn() } as unknown as WebSocket, 'earlier-session');
    findActiveSessionIds.mockImplementationOnce((sessionIds) => {
      testable.socketSessions.set(socket, 'new-session');
      return Promise.resolve(new Set(sessionIds));
    });

    await testable.validateSocketSessions();

    expect(socket.close).not.toHaveBeenCalled();
  });

  it('closes an oversized frame with 1009 without an uncaught socket error', async () => {
    const { repository } = setup();
    const server = createServer();
    await repository.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected HTTP server to listen on a TCP port');
    }
    const client = new WebSocket(`ws://127.0.0.1:${address.port}/events?ticket=${ACTIVITY_TICKET}`);

    try {
      await new Promise<void>((resolve, reject) => {
        client.once('open', resolve);
        client.once('error', reject);
      });
      const closed = new Promise<number>((resolve, reject) => {
        client.once('close', resolve);
        client.once('error', reject);
      });
      client.send(Buffer.alloc(1025));

      await expect(closed).resolves.toBe(1009);
    } finally {
      client.terminate();
      await repository.stop();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('ignores malformed subscriptions before authorization', async () => {
    const { canViewActivity, socket, subscriptions, testable } = setup();

    await testable.subscribeToActivity(socket, USER_ID, 'not json');
    await testable.subscribeToActivity(
      socket,
      USER_ID,
      JSON.stringify({ type: 'activity.subscribe', activityId: 'not-a-uuid' }),
    );
    await testable.subscribeToActivity(
      socket,
      USER_ID,
      JSON.stringify({ type: 'unexpected', activityId: ACTIVITY_ID }),
    );

    expect(canViewActivity).not.toHaveBeenCalled();
    expect(subscriptions.size).toBe(0);
  });

  it('allows only one in-flight authorization check per socket and clears pending state', async () => {
    const authorization = Promise.withResolvers<{ id: string; user_id: string }>();
    const canViewActivity = vi.fn(() => authorization.promise);
    const { socket, subscriptions, testable } = setup(canViewActivity);
    const secondActivityId = 'ae28456f-e5ed-44b2-9279-d9c36927d58e';

    const first = testable.subscribeToActivity(
      socket,
      USER_ID,
      JSON.stringify({ type: 'activity.subscribe', activityId: ACTIVITY_ID }),
    );
    const flooded = testable.subscribeToActivity(
      socket,
      USER_ID,
      JSON.stringify({ type: 'activity.subscribe', activityId: secondActivityId }),
    );

    expect(canViewActivity).toHaveBeenCalledOnce();
    expect(testable.pendingActivitySubscriptions.has(socket)).toBe(true);
    authorization.resolve({ id: ACTIVITY_ID, user_id: USER_ID });
    await Promise.all([first, flooded]);

    expect(subscriptions).toEqual(new Set([ACTIVITY_ID]));
    expect(testable.pendingActivitySubscriptions.has(socket)).toBe(false);
  });

  it('clears pending subscription state when the socket closes', async () => {
    const authorization = Promise.withResolvers<{ id: string; user_id: string }>();
    const { repository, testable } = setup(vi.fn(() => authorization.promise));
    const server = createServer();
    const socket = Object.assign(new EventEmitter(), { close: vi.fn(), send: vi.fn() }) as unknown as WebSocket;
    await repository.attach(server);
    testable.handleConnection(socket, { jobDashboard: false, sessionId: 'session-id', userId: USER_ID });

    socket.emit('message', JSON.stringify({ type: 'activity.subscribe', activityId: ACTIVITY_ID }));
    expect(testable.pendingActivitySubscriptions.has(socket)).toBe(true);

    socket.emit('close');
    expect(testable.pendingActivitySubscriptions.has(socket)).toBe(false);
    expect(testable.socketActivities.has(socket)).toBe(false);
    expect(testable.activityAuthorizationAttempts.has(socket)).toBe(false);

    authorization.resolve({ id: ACTIVITY_ID, user_id: USER_ID });
    await authorization.promise;
    await repository.stop();
  });

  it('bounds subscriptions without additional authorization calls', async () => {
    const { canViewActivity, socket, subscriptions, testable } = setup();
    for (let index = 0; index < 100; index += 1) {
      subscriptions.add(`existing-${index}`);
    }

    await testable.subscribeToActivity(
      socket,
      USER_ID,
      JSON.stringify({ type: 'activity.subscribe', activityId: ACTIVITY_ID }),
    );

    expect(canViewActivity).not.toHaveBeenCalled();
    expect(subscriptions.size).toBe(100);
  });

  it('stops authorization calls after denied attempts exhaust the socket budget', async () => {
    const canViewActivity = vi.fn(() => Promise.resolve(undefined));
    const { socket, testable } = setup(canViewActivity);
    const message = JSON.stringify({ type: 'activity.subscribe', activityId: ACTIVITY_ID });

    for (let attempt = 0; attempt < 110; attempt += 1) {
      await testable.subscribeToActivity(socket, USER_ID, message);
    }

    expect(canViewActivity).toHaveBeenCalledTimes(100);
    expect(testable.activityAuthorizationAttempts.get(socket)).toBe(100);
  });

  it('bounds concurrent authorization calls across sockets', async () => {
    const authorization = Promise.withResolvers<void>();
    let activeAuthorizations = 0;
    let highestConcurrentAuthorizations = 0;
    const canViewActivity = vi.fn(async () => {
      activeAuthorizations += 1;
      highestConcurrentAuthorizations = Math.max(highestConcurrentAuthorizations, activeAuthorizations);
      await authorization.promise;
      activeAuthorizations -= 1;
    });
    const { testable } = setup(canViewActivity);
    const sockets = Array.from({ length: 12 }, () => {
      const socket = {} as WebSocket;
      testable.socketActivities.set(socket, new Set());
      return socket;
    });

    const subscriptions = sockets.map((socket) =>
      testable.subscribeToActivity(
        socket,
        USER_ID,
        JSON.stringify({ type: 'activity.subscribe', activityId: ACTIVITY_ID }),
      ),
    );
    await vi.waitFor(() => expect(canViewActivity).toHaveBeenCalledTimes(8));
    expect(highestConcurrentAuthorizations).toBe(8);

    authorization.resolve();
    await Promise.all(subscriptions);

    expect(canViewActivity).toHaveBeenCalledTimes(12);
    expect(highestConcurrentAuthorizations).toBe(8);
    expect(testable.activeActivityAuthorizations).toBe(0);
    expect(testable.activityAuthorizationQueue).toHaveLength(0);
  });

  it('clears pending subscription state when stopped', async () => {
    const authorization = Promise.withResolvers<{ id: string; user_id: string }>();
    const { repository, socket, subscriptions, testable } = setup(vi.fn(() => authorization.promise));
    const subscription = testable.subscribeToActivity(
      socket,
      USER_ID,
      JSON.stringify({ type: 'activity.subscribe', activityId: ACTIVITY_ID }),
    );

    await repository.stop();

    expect(testable.pendingActivitySubscriptions.size).toBe(0);
    expect(testable.socketActivities.size).toBe(0);
    expect(testable.activityAuthorizationAttempts.size).toBe(0);
    expect(testable.activityAuthorizationQueue).toHaveLength(0);
    expect(testable.activeActivityAuthorizations).toBe(0);
    authorization.resolve({ id: ACTIVITY_ID, user_id: USER_ID });
    await subscription;
    expect(subscriptions.size).toBe(0);
  });

  it.each(['activity.comment.created', 'activity.comment.updated'] as const)(
    'withholds %s from users in a block relation with the commenter',
    async (type) => {
      const listBlockRelatedUserIds = vi.fn(() => Promise.resolve(new Set([BLOCKED_ID])));
      const {
        sockets: [owner, blocked, commenter],
        testable,
      } = setupCommentBroadcast(listBlockRelatedUserIds);

      await testable.broadcast(commentPayload(type, COMMENTER_ID));

      expect(listBlockRelatedUserIds).toHaveBeenCalledWith(COMMENTER_ID);
      expect(blocked.send).not.toHaveBeenCalled();
      expect(owner.send).toHaveBeenCalledOnce();
      expect(commenter.send).toHaveBeenCalledOnce();
    },
  );

  it('delivers a comment event to no one when the block lookup fails', async () => {
    const { sockets, testable } = setupCommentBroadcast(() => Promise.reject(new Error('unavailable')));

    await testable.broadcast(commentPayload('activity.comment.created', COMMENTER_ID));

    for (const socket of sockets) {
      expect(socket.send).not.toHaveBeenCalled();
    }
  });
});
