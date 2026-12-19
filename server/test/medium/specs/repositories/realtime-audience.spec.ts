import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { resolveEventAudience } from 'src/realtime/audience';
import { serializeRealtimeEvent, type WebsocketEvent } from 'src/realtime/protocol';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const commentBy = (activityId: string, authorId: string): WebsocketEvent =>
  serializeRealtimeEvent(
    'ActivityCommentCreated',
    { id: activityId },
    {
      id: crypto.randomUUID(),
      body: 'A comment',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      user: { id: authorId, firstName: 'Test', lastName: 'User', avatarUrl: null },
    },
  );

const ids = (...users: Array<{ id: string }>) => users.map(({ id }) => id).toSorted();

describe(resolveEventAudience.name, () => {
  let db: KondisDatabase;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = async () => {
    const factory = createMediumFactory(db);
    const [owner, follower, other, stranger] = await Promise.all([
      factory.newUser(),
      factory.newUser(),
      factory.newUser(),
      factory.newUser(),
    ]);
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'shared activity');
    await db
      .insertInto('user_follow')
      .values([follower, other].map(({ id }) => ({ follower_id: id, followee_id: owner.id })))
      .execute();
    const liked: WebsocketEvent = { type: 'activity.like.updated', activity: { id: activityId, likeCount: 1 } };
    const audience = async (event: WebsocketEvent) => {
      const users = await resolveEventAudience(db, event);
      return users.toSorted();
    };
    return { activityId, audience, follower, liked, other, owner, stranger };
  };

  it('is the owner of the activity and their followers', async () => {
    const { audience, follower, liked, other, owner } = await setup();

    await expect(audience(liked)).resolves.toEqual(ids(owner, follower, other));
  });

  it.each(['blocker', 'blocked'] as const)('leaves out a follower who is the %s of the owner', async (side) => {
    const { audience, follower, liked, other, owner } = await setup();
    const [blocker, blocked] = side === 'blocker' ? [other, owner] : [owner, other];
    await db.insertInto('user_block').values({ blocker_id: blocker.id, blocked_id: blocked.id }).execute();

    await expect(audience(liked)).resolves.toEqual(ids(owner, follower));
  });

  it('is empty for an activity that does not exist', async () => {
    const { audience } = await setup();

    await expect(
      audience({ type: 'activity.like.updated', activity: { id: crypto.randomUUID(), likeCount: 1 } }),
    ).resolves.toEqual([]);
  });

  it('is the broadcasting user and their followers for a live strength update', async () => {
    const { audience, follower, other, owner } = await setup();

    await expect(
      audience({
        type: 'live-strength.updated',
        userId: owner.id,
        live: { id: crypto.randomUUID() },
      } as WebsocketEvent),
    ).resolves.toEqual(ids(owner, follower, other));
  });

  it.each(['blocker', 'blocked'] as const)(
    'leaves out the %s of the author of a comment, and keeps the author',
    async (side) => {
      const { activityId, audience, follower, other, owner } = await setup();
      const [blocker, blocked] = side === 'blocker' ? [other, follower] : [follower, other];
      await db.insertInto('user_block').values({ blocker_id: blocker.id, blocked_id: blocked.id }).execute();

      await expect(audience(commentBy(activityId, follower.id))).resolves.toEqual(ids(owner, follower));
      await expect(audience(commentBy(activityId, owner.id))).resolves.toEqual(ids(owner, follower, other));
    },
  );

  it('keeps everyone for a comment event without the comment body', async () => {
    const { activityId, audience, follower, other, owner } = await setup();
    await db.insertInto('user_block').values({ blocker_id: other.id, blocked_id: follower.id }).execute();

    await expect(
      audience({ type: 'activity.comment.deleted', activity: { id: activityId }, commentId: crypto.randomUUID() }),
    ).resolves.toEqual(ids(owner, follower, other));
  });

  it('never includes a user who does not follow the owner', async () => {
    const { activityId, audience, stranger } = await setup();

    await expect(audience(commentBy(activityId, stranger.id))).resolves.not.toContain(stranger.id);
  });
});
