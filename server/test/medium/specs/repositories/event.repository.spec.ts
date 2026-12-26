import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import type { ActivityDto } from 'src/dtos/activity.dto';
import { LiveActivityProgressEventStatus } from 'src/enum';
import { serializeRealtimeEvent } from 'src/realtime/protocol';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { SocialRepository } from 'src/repositories/social.repository';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, getTestDatabaseConfig, resetMediumTestDatabase } from 'test/medium/test-db';

type BroadcastingRepository = {
  socketServer?: { clients: Set<WebSocket> };
  socketUsers: Map<WebSocket, string>;
  socketActivities: Map<WebSocket, Set<string>>;
  broadcast(payload: string): Promise<void>;
};

const connect = (sut: PostgresRealtimeRepository, sockets: Array<[string, string[]]>) => {
  const testable = sut as unknown as BroadcastingRepository;
  const clients = sockets.map(([userId, activityIds]) => {
    const client = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
    testable.socketUsers.set(client, userId);
    testable.socketActivities.set(client, new Set(activityIds));
    return client;
  });
  testable.socketServer = { clients: new Set(clients) };
  return { clients, testable };
};

const commentPayload = (
  type: 'ActivityCommentCreated' | 'ActivityCommentUpdated',
  activityId: string,
  author: { id: string },
) =>
  JSON.stringify(
    serializeRealtimeEvent(
      type,
      { id: activityId },
      {
        id: crypto.randomUUID(),
        body: 'A comment the blocked user must not see',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        user: { id: author.id, firstName: 'Test', lastName: 'User', avatarUrl: null },
      },
    ),
  );

const blockedFollowers = async (db: KondisDatabase) => {
  const factory = createMediumFactory(db);
  const [owner, blocked, blocker, bystander] = await Promise.all([
    factory.newUser(),
    factory.newUser(),
    factory.newUser(),
    factory.newUser(),
  ]);
  const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'shared activity');
  await db
    .insertInto('user_follow')
    .values([blocked, blocker, bystander].map(({ id }) => ({ follower_id: id, followee_id: owner.id })))
    .execute();
  await db.insertInto('user_block').values({ blocker_id: blocker.id, blocked_id: blocked.id }).execute();
  return { activityId, blocked, blocker, bystander, owner };
};

describe(PostgresRealtimeRepository.name, () => {
  let db: KondisDatabase;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = () => ({
    sut: new PostgresRealtimeRepository(
      db,
      { database: getTestDatabaseConfig() } as never,
      new SocialRepository(db),
      new SessionRepository(db),
    ),
  });

  it('publishes activity events through PostgreSQL notifications', async () => {
    const { sut } = setup();
    const activity = {
      id: crypto.randomUUID(),
      sport: 'run',
      name: 'medium test',
      description: null,
      excludeFromRankings: false,
      mapType: null,
      tags: [],
      startedAt: new Date().toISOString(),
      timezoneOffsetMinutes: 0,
      location: null,
      metrics: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as ActivityDto;

    await expect(sut.emit('ActivityCreate', activity)).resolves.toBeUndefined();
    await expect(
      sut.emit(
        'ActivityCommentCreated',
        { id: activity.id },
        {
          id: crypto.randomUUID(),
          body: 'A realtime comment',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          user: {
            id: crypto.randomUUID(),
            firstName: 'Test',
            lastName: 'User',
            avatarUrl: null,
          },
        },
      ),
    ).resolves.toBeUndefined();
  });

  it('publishes targeted notification and read events', async () => {
    const { sut } = setup();

    await expect(
      sut.emit('NotificationCreated', {
        recipientId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        type: 'activity_like',
        createdAt: new Date().toISOString(),
        activityId: crypto.randomUUID(),
      }),
    ).resolves.toBeUndefined();
    await expect(
      sut.emit('NotificationsRead', {
        userId: crypto.randomUUID(),
        readAt: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined();
  });

  describe('comment events from a blocked commenter', () => {
    it.each(['ActivityCommentCreated', 'ActivityCommentUpdated'] as const)(
      'withholds %s by a blocker from the user they blocked',
      async (type) => {
        const { sut } = setup();
        const { activityId, blocked, blocker, bystander, owner } = await blockedFollowers(db);
        const {
          clients: [blockedSocket, ownerSocket, bystanderSocket],
          testable,
        } = connect(sut, [
          [blocked.id, [activityId]],
          [owner.id, []],
          [bystander.id, []],
        ]);

        await testable.broadcast(commentPayload(type, activityId, blocker));

        expect(blockedSocket.send).not.toHaveBeenCalled();
        expect(ownerSocket.send).toHaveBeenCalledOnce();
        expect(bystanderSocket.send).toHaveBeenCalledOnce();
      },
    );

    it.each(['ActivityCommentCreated', 'ActivityCommentUpdated'] as const)(
      'withholds %s by a blocked user from their blocker',
      async (type) => {
        const { sut } = setup();
        const { activityId, blocked, blocker, bystander, owner } = await blockedFollowers(db);
        const {
          clients: [blockerSocket, ownerSocket, bystanderSocket],
          testable,
        } = connect(sut, [
          [blocker.id, [activityId]],
          [owner.id, []],
          [bystander.id, []],
        ]);

        await testable.broadcast(commentPayload(type, activityId, blocked));

        expect(blockerSocket.send).not.toHaveBeenCalled();
        expect(ownerSocket.send).toHaveBeenCalledOnce();
        expect(bystanderSocket.send).toHaveBeenCalledOnce();
      },
    );
  });

  it('tells only the owner that a recording has ended', async () => {
    const { sut } = setup();
    const { owner, blocked, blocker, bystander } = await blockedFollowers(db);
    const { clients, testable } = connect(
      sut,
      [owner, blocked, blocker, bystander].map(({ id }) => [id, []]),
    );
    const event = {
      id: crypto.randomUUID(),
      status: LiveActivityProgressEventStatus.Ended,
      elapsedSeconds: 1,
      distanceMeters: 0,
      lastSequence: 0,
      recordedAt: null,
      position: null,
    };

    await testable.broadcast(JSON.stringify(serializeRealtimeEvent('LiveActivityUpdated', owner.id, event)));

    expect(clients.map(({ send }) => vi.mocked(send).mock.calls.length)).toEqual([1, 0, 0, 0]);
  });
});
