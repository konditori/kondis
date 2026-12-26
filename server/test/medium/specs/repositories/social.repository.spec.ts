import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SocialRepository } from 'src/repositories/social.repository';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const counts = async (sut: SocialRepository, ids: string[], viewerId: string) => {
  const rows = await sut.activityEngagement(ids, viewerId);
  return new Map(
    rows.map((row) => [row.activity_id, [Number(row.like_count), Number(row.comment_count), !!row.viewer_liked]]),
  );
};

describe(SocialRepository.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = () => ({ sut: new SocialRepository(db), factory: createMediumFactory(db) });
  const like = (activityId: string, userIds: string[]) =>
    db
      .insertInto('activity_like')
      .values(userIds.map((user_id) => ({ activity_id: activityId, user_id })))
      .execute();
  const comment = (activityId: string, userIds: string[]) =>
    db
      .insertInto('activity_comment')
      .values(userIds.map((user_id) => ({ activity_id: activityId, user_id, body: 'Nice' })))
      .execute();

  describe('activityEngagement', () => {
    it('counts likes and comments apart, for each activity and viewer', async () => {
      const { sut, factory } = setup();
      const [owner, viewer, other] = [await factory.newUser(), await factory.newUser(), await factory.newUser()];
      const activity = (name: string) => factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), name);
      const both = await activity('both');
      const onlyLikes = await activity('only likes');
      const onlyComments = await activity('only comments');
      const neither = await activity('neither');
      const notAsked = await activity('not asked for');
      await like(both, [owner.id, viewer.id, other.id]);
      await like(onlyLikes, [owner.id, other.id]);
      await like(notAsked, [viewer.id]);
      await comment(both, [viewer.id, viewer.id, other.id, owner.id]);
      await comment(onlyComments, [other.id, other.id]);
      await comment(notAsked, [viewer.id]);
      const ids = [neither, onlyComments, both, onlyLikes];

      await expect(counts(sut, ids, viewer.id)).resolves.toEqual(
        new Map([
          [both, [3, 4, true]],
          [onlyLikes, [2, 0, false]],
          [onlyComments, [0, 2, false]],
          [neither, [0, 0, false]],
        ]),
      );
      await expect(counts(sut, [both, onlyLikes], other.id)).resolves.toEqual(
        new Map([
          [both, [3, 4, true]],
          [onlyLikes, [2, 0, true]],
        ]),
      );
    });

    it('counts the likes and comments of people the viewer blocked too', async () => {
      const { sut, factory } = setup();
      const [viewer, blocked] = [await factory.newUser(), await factory.newUser()];
      const id = await factory.newActivity(viewer.id, new Date('2024-01-01T08:00:00.000Z'), 'run');
      await like(id, [blocked.id]);
      await comment(id, [blocked.id]);
      await db.insertInto('user_block').values({ blocker_id: viewer.id, blocked_id: blocked.id }).execute();

      await expect(counts(sut, [id], viewer.id)).resolves.toEqual(new Map([[id, [1, 1, false]]]));
    });

    it('gives an activity asked for twice once, and nothing for one that does not exist', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const id = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'run');
      await like(id, [user.id]);

      const rows = await sut.activityEngagement([id, id, crypto.randomUUID()], user.id);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ activity_id: id, viewer_liked: true });
      await expect(sut.activityEngagement([], user.id)).resolves.toEqual([]);
    });
  });
});
