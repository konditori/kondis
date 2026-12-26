import { sql } from 'kysely';
import { type PromiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotFoundError } from 'src/errors';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { SocialService } from 'src/services/social.service';

import { createMediumFactory } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

describe(SocialService.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  let testApp: TestApp;
  let sut: PromiseService<SocialService>;
  let factory: ReturnType<typeof createMediumFactory>;
  let eventRepository: PostgresRealtimeRepository;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    sut = testApp.get(SocialService);
    eventRepository = testApp.get(PostgresRealtimeRepository);
    factory = createMediumFactory(db);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  it('creates, lists, updates, and deletes comments chronologically', async () => {
    const owner = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'commented activity');

    const first = await sut.addComment(activityId, owner.id, 'First');
    const second = await sut.addComment(activityId, owner.id, 'Second');
    const listed = await sut.comments(activityId, owner.id);

    expect(listed.comments.map(({ body }) => body)).toEqual(['First', 'Second']);
    expect(listed.comments[0].user.id).toBe(owner.id);

    const updated = await sut.updateComment(activityId, second.id, owner.id, 'Updated');
    expect(updated.body).toBe('Updated');

    await sut.deleteComment(activityId, first.id, owner.id);
    await expect(sut.comments(activityId, owner.id)).resolves.toMatchObject({
      comments: [{ id: second.id, body: 'Updated' }],
    });
  });

  it('pages comments without repeating one', async () => {
    const owner = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'commented activity');
    const ids = Array.from({ length: 3 }, () => crypto.randomUUID()).toSorted();
    await db
      .insertInto('activity_comment')
      .values(
        // The last two differ only in their ids, and none has a time a Date can hold.
        ids.map((id, index) => ({
          id,
          activity_id: activityId,
          user_id: owner.id,
          body: 'Nice',
          created_at: sql<Date>`${index === 0 ? '2024-01-01T09:00:00.123456Z' : '2024-01-01T09:00:00.123457Z'}::timestamptz`,
        })),
      )
      .execute();

    const listed: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < ids.length; page += 1) {
      const { comments, nextCursor } = await sut.comments(activityId, owner.id, cursor, 1);
      listed.push(...comments.map(({ id }) => id));
      cursor = nextCursor ?? undefined;
    }

    expect(listed).toEqual(ids);
    expect(cursor).toBeUndefined();
  });

  it('answers a follow request sent twice at once like the first one, and says so to the other person once', async () => {
    const [requester, target] = [await factory.newUser(), await factory.newUser()];

    let second: Promise<PromiseSettledResult<unknown>[]> | undefined;
    await db.transaction().execute(async (trx) => {
      await trx.insertInto('follow_request').values({ requester_id: requester.id, target_id: target.id }).execute();
      second = Promise.allSettled([sut.sendRequest(requester.id, target.id)]);
      // Long enough for the second request to find nothing and then wait for this transaction.
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    await expect(second).resolves.toMatchObject([{ status: 'fulfilled', value: { outgoingRequest: true } }]);
    await expect(sut.notifications(target.id)).resolves.toMatchObject({ notifications: [] });
  });

  it('tells who sends a follow request that the other person has sent one too', async () => {
    const [first, second] = [await factory.newUser(), await factory.newUser()];
    await expect(sut.sendRequest(first.id, second.id)).resolves.toMatchObject({
      incomingRequest: false,
      outgoingRequest: true,
    });
    await expect(sut.notifications(second.id)).resolves.toMatchObject({
      notifications: [{ type: 'follow_request', actor: { id: first.id } }],
    });

    await expect(sut.sendRequest(second.id, first.id)).resolves.toMatchObject({
      incomingRequest: true,
      outgoingRequest: true,
    });
  });

  it('emits a realtime event when a comment is created', async () => {
    const owner = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'commented activity');
    const emit = vi.spyOn(eventRepository, 'emit').mockResolvedValue();

    const created = await sut.addComment(activityId, owner.id, '  Original  ');
    expect(emit).toHaveBeenCalledWith(
      'ActivityCommentCreated',
      { id: activityId },
      expect.objectContaining({ id: created.id, body: 'Original', user: expect.objectContaining({ id: owner.id }) }),
    );
  });

  it('emits a realtime event when a comment is edited', async () => {
    const owner = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'commented activity');
    const emit = vi.spyOn(eventRepository, 'emit').mockResolvedValue();
    const created = await sut.addComment(activityId, owner.id, 'Original');
    emit.mockClear();

    const updated = await sut.updateComment(activityId, created.id, owner.id, '  Edited  ');
    expect(emit).toHaveBeenCalledWith(
      'ActivityCommentUpdated',
      { id: activityId },
      expect.objectContaining({ id: created.id, body: 'Edited', user: expect.objectContaining({ id: owner.id }) }),
    );
    expect(updated.body).toBe('Edited');
  });

  it('emits a realtime event when a comment is deleted', async () => {
    const owner = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'commented activity');
    const emit = vi.spyOn(eventRepository, 'emit').mockResolvedValue();
    const created = await sut.addComment(activityId, owner.id, 'Original');
    emit.mockClear();

    await sut.deleteComment(activityId, created.id, owner.id);
    expect(emit).toHaveBeenCalledWith('ActivityCommentDeleted', { id: activityId }, created.id);
  });

  it('allows only the comment author to edit or delete a comment', async () => {
    const owner = await factory.newUser();
    const other = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'owned activity');
    await db.insertInto('user_follow').values({ follower_id: other.id, followee_id: owner.id }).execute();
    const comment = await sut.addComment(activityId, owner.id, 'Owner comment');

    await expect(sut.updateComment(activityId, comment.id, other.id, 'Changed')).rejects.toBeInstanceOf(NotFoundError);
    await expect(sut.deleteComment(activityId, comment.id, other.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(sut.comments(activityId, owner.id)).resolves.toMatchObject({ comments: [{ body: 'Owner comment' }] });
  });

  it('rejects edits to an earlier comment once the activity owner blocks the author', async () => {
    const owner = await factory.newUser();
    const follower = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'blocked activity');
    await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: owner.id }).execute();
    const comment = await sut.addComment(activityId, follower.id, 'Original');
    await sut.block(owner.id, follower.id);
    const emit = vi.spyOn(eventRepository, 'emit').mockResolvedValue();

    await expect(sut.updateComment(activityId, comment.id, follower.id, 'Edited')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(emit).not.toHaveBeenCalled();
    // The owner's comment list hides the blocked author's comments, so read the row directly.
    const commentRows = () =>
      db.selectFrom('activity_comment').select(['id', 'body']).where('activity_id', '=', activityId).execute();
    await expect(commentRows()).resolves.toEqual([{ id: comment.id, body: 'Original' }]);

    await sut.deleteComment(activityId, comment.id, follower.id);
    await expect(commentRows()).resolves.toEqual([]);
  });

  it('rejects edits to an earlier comment once the author stops following the owner', async () => {
    const owner = await factory.newUser();
    const follower = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'unfollowed activity');
    await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: owner.id }).execute();
    const comment = await sut.addComment(activityId, follower.id, 'Original');
    await db.deleteFrom('user_follow').where('follower_id', '=', follower.id).execute();
    const emit = vi.spyOn(eventRepository, 'emit').mockResolvedValue();

    await expect(sut.updateComment(activityId, comment.id, follower.id, 'Edited')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(emit).not.toHaveBeenCalled();
    await expect(sut.comments(activityId, owner.id)).resolves.toMatchObject({
      comments: [{ id: comment.id, body: 'Original' }],
    });
  });

  it('tracks likes idempotently and removes them', async () => {
    const owner = await factory.newUser();
    const follower = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'liked activity');

    await expect(sut.like(activityId, follower.id, true)).rejects.toBeInstanceOf(NotFoundError);
    await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: owner.id }).execute();

    await expect(sut.like(activityId, follower.id, true)).resolves.toEqual({ liked: true, likeCount: 1 });
    await expect(sut.like(activityId, follower.id, true)).resolves.toEqual({ liked: true, likeCount: 1 });
    await expect(sut.like(activityId, follower.id, false)).resolves.toEqual({ liked: false, likeCount: 0 });
  });

  it('lists likers and notifies an activity owner only once per new like', async () => {
    const owner = await factory.newUser();
    const follower = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'liked activity');
    await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: owner.id }).execute();

    await sut.like(activityId, follower.id, true);
    await sut.like(activityId, follower.id, true);

    await expect(sut.likers(activityId, owner.id)).resolves.toMatchObject([
      { id: follower.id, firstName: follower.firstName, lastName: follower.lastName },
    ]);
    await expect(sut.notifications(owner.id)).resolves.toMatchObject({
      notifications: [
        {
          type: 'activity_like',
          activityId,
          activityName: 'liked activity',
          actor: { id: follower.id },
        },
      ],
    });
  });

  it.each([
    [
      'the liker has blocked the viewer',
      (viewerId: string, likerId: string) => ({ blocker_id: likerId, blocked_id: viewerId }),
    ],
    [
      'the viewer has blocked the liker',
      (viewerId: string, likerId: string) => ({ blocker_id: viewerId, blocked_id: likerId }),
    ],
  ])('hides likers in a block relation with the viewer when %s', async (_, block) => {
    const owner = await factory.newUser();
    const viewer = await factory.newUser();
    const blockedLiker = await factory.newUser();
    const otherLiker = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'liked activity');
    await db
      .insertInto('user_follow')
      .values([viewer, blockedLiker, otherLiker].map(({ id }) => ({ follower_id: id, followee_id: owner.id })))
      .execute();
    await sut.like(activityId, blockedLiker.id, true);
    await sut.like(activityId, otherLiker.id, true);
    await db.insertInto('user_block').values(block(viewer.id, blockedLiker.id)).execute();

    const likers = await sut.likers(activityId, viewer.id);
    expect(likers.map(({ id }) => id)).toEqual([otherLiker.id]);
    await expect(sut.likers(activityId, owner.id)).resolves.toHaveLength(2);
  });

  it('notifies an activity owner when a follower comments', async () => {
    const owner = await factory.newUser();
    const follower = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'commented activity');
    await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: owner.id }).execute();

    const emit = vi.spyOn(eventRepository, 'emit');

    await sut.addComment(activityId, follower.id, 'Nice work');

    expect(emit).toHaveBeenCalledWith(
      'NotificationCreated',
      expect.objectContaining({ recipientId: owner.id, type: 'activity_comment' }),
    );
    await expect(sut.notifications(owner.id)).resolves.toMatchObject({
      notifications: [
        {
          type: 'activity_comment',
          activityId,
          activityName: 'commented activity',
          actor: { id: follower.id },
        },
      ],
    });
  });

  it('tracks unread notifications and marks them read', async () => {
    const owner = await factory.newUser();
    const follower = await factory.newUser();
    const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'read state activity');
    await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: owner.id }).execute();

    await sut.like(activityId, follower.id, true);
    await expect(sut.notifications(owner.id)).resolves.toMatchObject({ unreadCount: 1 });

    await expect(sut.markNotificationsRead(owner.id)).resolves.toEqual({ markedRead: true });
    await expect(sut.notifications(owner.id)).resolves.toMatchObject({
      unreadCount: 0,
      notifications: [{ readAt: expect.any(String) }],
    });
  });

  it('notifies a user about a new follow request without duplicating retries', async () => {
    const requester = await factory.newUser();
    const target = await factory.newUser();

    await expect(sut.sendRequest(requester.id, target.id)).resolves.toMatchObject({ outgoingRequest: true });
    await expect(sut.sendRequest(requester.id, target.id)).resolves.toMatchObject({ outgoingRequest: true });

    await expect(sut.notifications(target.id)).resolves.toMatchObject({
      notifications: [
        {
          type: 'follow_request',
          activityId: null,
          actor: { id: requester.id },
        },
      ],
    });
  });

  describe('people', () => {
    const unrelated = {
      following: false,
      incomingRequest: false,
      outgoingRequest: false,
      blockedByViewer: false,
      blockedViewer: false,
    };

    beforeEach(async () => {
      // The list holds every user, and the reset keeps those of earlier tests.
      await db.deleteFrom('user').execute();
    });

    it('lists everyone the viewer may see with their own relation', async () => {
      const viewer = await factory.newUser({ first_name: 'Viewer' });
      const stranger = await factory.newUser({ first_name: 'A stranger' });
      const followed = await factory.newUser({ first_name: 'B followed' });
      const follower = await factory.newUser({ first_name: 'C follower' });
      const incoming = await factory.newUser({ first_name: 'D incoming' });
      const outgoing = await factory.newUser({ first_name: 'E outgoing' });
      const blocked = await factory.newUser({ first_name: 'F blocked' });
      const blocker = await factory.newUser({ first_name: 'G blocker' });
      await db
        .insertInto('user_follow')
        .values([
          { follower_id: viewer.id, followee_id: followed.id },
          { follower_id: follower.id, followee_id: viewer.id },
          { follower_id: stranger.id, followee_id: followed.id },
        ])
        .execute();
      await sut.sendRequest(incoming.id, viewer.id);
      await sut.sendRequest(viewer.id, outgoing.id);
      await sut.block(viewer.id, blocked.id);
      await sut.block(blocker.id, viewer.id);

      const people = await sut.people(viewer.id);
      expect(people.map(({ user, relation }) => [user.id, relation])).toEqual([
        [stranger.id, unrelated],
        [followed.id, { ...unrelated, following: true }],
        [follower.id, unrelated],
        [incoming.id, { ...unrelated, incomingRequest: true }],
        [outgoing.id, { ...unrelated, outgoingRequest: true }],
      ]);

      // One person at a time gives the same answer, and also covers the blocks the list leaves out.
      for (const listed of people) {
        await expect(sut.person(viewer.id, listed.user.id)).resolves.toEqual(listed);
      }
      await expect(sut.person(viewer.id, blocked.id)).resolves.toMatchObject({
        relation: { ...unrelated, blockedByViewer: true },
      });
      await expect(sut.person(viewer.id, blocker.id)).rejects.toBeInstanceOf(NotFoundError);
    });

    it('searches first and last names', async () => {
      const viewer = await factory.newUser({ first_name: 'Anna', last_name: 'Viewer' });
      const anna = await factory.newUser({ first_name: 'Anna', last_name: 'Berg' });
      const johan = await factory.newUser({ first_name: 'Johan', last_name: 'Annasson' });
      await factory.newUser({ first_name: 'Erik', last_name: 'Lund' });
      await db.insertInto('user_follow').values({ follower_id: viewer.id, followee_id: johan.id }).execute();

      await expect(sut.people(viewer.id, ' anna ')).resolves.toMatchObject([
        { user: { id: anna.id }, relation: unrelated },
        { user: { id: johan.id }, relation: { ...unrelated, following: true } },
      ]);
      await expect(sut.people(viewer.id, 'anna berg')).resolves.toMatchObject([{ user: { id: anna.id } }]);
      await expect(sut.people(viewer.id, 'nobody')).resolves.toEqual([]);
      await expect(sut.people(viewer.id, ' ')).resolves.toHaveLength(3);
    });

    it('finds a person whose id is sent in upper case', async () => {
      const viewer = await factory.newUser();
      const target = await factory.newUser();
      await sut.sendRequest(viewer.id, target.id.toUpperCase());

      await expect(sut.person(viewer.id, target.id.toUpperCase())).resolves.toMatchObject({
        user: { id: target.id },
        relation: { ...unrelated, outgoingRequest: true },
      });
    });
  });
});
