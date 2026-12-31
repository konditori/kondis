import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';

import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import type { SessionRepository } from 'src/repositories/session.repository';
import type { KondisDatabase } from 'src/types';

const USER_ID = '8300a315-5101-4bbf-8813-6244965ed9b5';
const ACTIVITY_ID = '77d8c0b4-5d9b-44df-8676-8a15abf27d50';
const ACTIVITY_TICKET = 'activity-ticket';

type TestableEventRepository = {
  listener?: EventEmitter;
  socketSessions: Map<WebSocket, string>;
  socketUsers: Map<WebSocket, string>;
  broadcast(payload: string): Promise<void>;
  recipientsFor(event: unknown): Promise<Set<string>>;
  validateSocketSessions(): Promise<void>;
};

const findActiveSessionIds = vi.fn((sessionIds: string[]) => Promise.resolve(new Set(sessionIds)));
const credentials = {
  findEventTicket: () => Promise.resolve({ scope: 'activity-events', sessionId: 'session-id', userId: USER_ID }),
  findActiveSessionIds,
} as unknown as SessionRepository;

const setup = (db = {} as KondisDatabase) => {
  const repository = new PostgresRealtimeRepository(db, { database: {} } as EnvConfigRepository, credentials);
  return { repository, testable: repository as unknown as TestableEventRepository };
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
    const { repository } = setup();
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

  it('stops delivering comment events to a socket once its user is no longer a recipient', async () => {
    const ownerId = 'd3f0f4b7-2a43-4c5e-9d7a-7a2f1c7e5b10';
    const { testable } = setup();
    const viewer = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
    testable.socketUsers.set(viewer, USER_ID);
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

  it('delivers a comment event to no one when its audience cannot be looked up', async () => {
    const getExecutor = vi.fn(() => {
      throw new Error('unavailable');
    });
    const { testable } = setup({ getExecutor } as unknown as KondisDatabase);
    const owner = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
    testable.socketUsers.set(owner, USER_ID);

    await testable.broadcast(
      JSON.stringify({ type: 'activity.comment.deleted', activity: { id: ACTIVITY_ID }, commentId: 'comment' }),
    );

    expect(getExecutor).toHaveBeenCalled();
    expect(owner.send).not.toHaveBeenCalled();
  });
});
