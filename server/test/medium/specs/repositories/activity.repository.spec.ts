import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ActivityType, StreamType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const gps = (latitude: number[], longitude: number[]) => [
  { type: StreamType.Time, data: latitude.map((_, index) => index) },
  { type: StreamType.Latitude, data: latitude },
  { type: StreamType.Longitude, data: longitude },
];

// Eleven points `step` degrees apart, every other one 0.0002 degrees off the line.
const zigzag = (step: number) => ({
  latitude: Array.from({ length: 11 }, (_, index) => 58 + (index % 2) * 0.0002),
  longitude: Array.from({ length: 11 }, (_, index) => 15.12345678 + index * step),
});

describe(ActivityRepository.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = () => ({ sut: new ActivityRepository(db), factory: createMediumFactory(db) });

  it('creates, reads and updates an activity', async () => {
    const { sut, factory } = setup();
    const user = await factory.newUser();
    const id = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), 'morning run');

    await expect(sut.getById(id, user.id)).resolves.toMatchObject({ id, name: 'morning run' });
    await expect(sut.update(id, { name: 'updated run' }, user.id)).resolves.toMatchObject({ name: 'updated run' });
    await expect(sut.listRecentPage({ limit: 10, userId: user.id })).resolves.toHaveLength(1);
  });

  it('keeps users isolated when listing activities', async () => {
    const { sut, factory } = setup();
    const owner = await factory.newUser();
    const other = await factory.newUser();
    await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00Z'), 'owner activity');
    await factory.newActivity(other.id, new Date('2024-01-02T08:00:00Z'), 'other activity');

    const page = await sut.listRecentPage({ limit: 10, userId: owner.id });
    expect(page).toHaveLength(1);
    expect(page[0]?.name).toBe('owner activity');
  });

  describe('listRecentPage', () => {
    it('fills the feed from the viewer and the people they follow, unless either blocked the other', async () => {
      const { sut, factory } = setup();
      const [viewer, friend, blocked, blocking, stranger] = [
        await factory.newUser(),
        await factory.newUser(),
        await factory.newUser(),
        await factory.newUser(),
        await factory.newUser(),
      ];
      for (const followee of [friend, blocked, blocking]) {
        await db.insertInto('user_follow').values({ follower_id: viewer.id, followee_id: followee.id }).execute();
      }
      await db
        .insertInto('user_block')
        .values([
          { blocker_id: viewer.id, blocked_id: blocked.id },
          { blocker_id: blocking.id, blocked_id: viewer.id },
        ])
        .execute();
      for (const [name, user] of Object.entries({ viewer, friend, blocked, blocking, stranger })) {
        await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), `${name} run`);
      }

      const feed = await sut.listRecentPage({ limit: 10, feedUserId: viewer.id });
      const found = await sut.listRecentPage({ limit: 10, feedUserId: viewer.id, search: 'run' });

      expect(new Set(feed.map(({ name }) => name))).toEqual(new Set(['friend run', 'viewer run']));
      expect(found).toEqual(feed);
      await expect(sut.count(undefined, undefined, undefined, 'any', viewer.id)).resolves.toBe(2);
      await expect(sut.count('run', undefined, undefined, 'any', viewer.id)).resolves.toBe(2);
      await expect(sut.listRecentPage({ limit: 10, feedUserId: stranger.id })).resolves.toHaveLength(1);
    });

    it('pages through activities of several people that started at the same moment', async () => {
      const { sut, factory } = setup();
      const viewer = await factory.newUser();
      const friend = await factory.newUser();
      await db.insertInto('user_follow').values({ follower_id: viewer.id, followee_id: friend.id }).execute();
      const ids: string[] = [];
      for (const hour of [8, 9]) {
        const start = new Date(Date.UTC(2024, 0, 1, hour));
        const sameStart = [
          await factory.newActivity(viewer.id, start, 'mine'),
          await factory.newActivity(friend.id, start, 'theirs'),
          await factory.newActivity(friend.id, start, 'theirs too'),
        ];
        ids.unshift(...sameStart.toSorted((a, b) => b.localeCompare(a)));
      }

      const seen: string[] = [];
      let cursor: { startedAt: Date; id: string } | undefined;
      for (;;) {
        const [activity] = await sut.listRecentPage({ limit: 1, feedUserId: viewer.id, cursor });
        if (!activity) {
          break;
        }
        seen.push(activity.id);
        cursor = { startedAt: new Date(activity.started_at), id: activity.id };
      }

      expect(seen).toEqual(ids);
    });

    it('searches names, descriptions, sports and tags, with ILIKE wildcards', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const start = new Date('2024-01-01T08:00:00Z');
      const plain = await factory.newActivity(user.id, start, 'Lunch');
      const described = await factory.newActivity(user.id, start, 'Evening');
      const tagged = await factory.newActivity(user.id, start, 'Morning');
      const ride = await factory.newActivity(user.id, start, 'Commuter', [], {}, ActivityType.GravelRide);
      await sut.update(described, { description: 'Easy lunch lap' });
      await sut.update(tagged, { tags: ['race', 'commute'] });
      const search = async (text: string) => {
        const rows = await sut.listRecentPage({ limit: 10, userId: user.id, search: text });
        await expect(sut.count(text, user.id)).resolves.toBe(rows.length);
        return rows.map(({ id }) => id).toSorted();
      };

      await expect(search('LUNCH')).resolves.toEqual([plain, described].toSorted());
      await expect(search('Commut')).resolves.toEqual([tagged, ride].toSorted());
      await expect(search('gravel')).resolves.toEqual([ride]);
      await expect(search('l_nch l%p')).resolves.toEqual([described]);
      await expect(search('gravel_r')).resolves.toEqual([ride]);
      await expect(search('r_ce')).resolves.toEqual([tagged]);
      await expect(search('race%commute')).resolves.toEqual([]);
      await expect(search(',')).resolves.toEqual([]);
      await expect(search('{')).resolves.toEqual([]);
      await expect(search('nowhere')).resolves.toEqual([]);
    });

    it('draws a long track without details too small to see, and a small one as it is stored', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const small = zigzag(0.0002);
      const long = zigzag(0.2);
      const start = new Date('2024-01-01T08:00:00Z');
      const smallId = await factory.newActivity(user.id, start, 'small', gps(small.latitude, small.longitude));
      const longId = await factory.newActivity(user.id, start, 'long', gps(long.latitude, long.longitude));

      const page = await sut.listRecentPage({ limit: 10, userId: user.id });
      const track = (id: string) =>
        JSON.parse(page.find((activity) => activity.id === id)?.track_geojson ?? '') as {
          type: string;
          coordinates: number[][];
        };

      expect(track(smallId).coordinates).toHaveLength(11);
      expect(track(longId)).toEqual({
        type: 'LineString',
        coordinates: [
          [15.123457, 58],
          [17.123457, 58],
        ],
      });
      const detail = await sut.getDetailById(longId, user.id);
      expect((JSON.parse(detail?.track_geojson ?? '') as { coordinates: number[][] }).coordinates).toHaveLength(11);
    });

    it('simplifies the track of a detail only where that does not show on a map of the whole route', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const start = new Date('2024-01-01T08:00:00Z');
      const points = async (id: string, simplifiedTrack?: boolean) => {
        const detail = await sut.getDetailById(id, user.id, { simplifiedTrack });
        return detail?.track_geojson
          ? (JSON.parse(detail.track_geojson) as { coordinates: number[][] }).coordinates
          : null;
      };
      // Every other point is a metre off the line between the ends, which are 1.2 km or 600 m apart.
      const wobbly = (step: number) =>
        factory.newActivity(
          user.id,
          start,
          'wobbly',
          gps(
            Array.from({ length: 11 }, (_, index) => 58 + index * step),
            Array.from({ length: 11 }, (_, index) => 15 + (index % 2) * 0.000015),
          ),
        );

      const long = await wobbly(0.0011);
      await expect(points(long)).resolves.toHaveLength(11);
      await expect(points(long, true)).resolves.toEqual([
        [15, 58],
        [15, 58.011],
      ]);
      const short = await wobbly(0.00055);
      await expect(points(short, true)).resolves.toEqual(await points(short));
      const still = await factory.newActivity(user.id, start, 'one fix', gps([58], [15]));
      await expect(points(still, true)).resolves.toBeNull();
    });
  });

  describe('location', () => {
    it('places a recording at its first GPS fix and lists it there', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const id = await factory.newActivity(
        user.id,
        new Date('2024-01-01T08:00:00Z'),
        'run',
        gps([NaN, 59.3293, 59.33], [18.0686, 18.0686, 18.07]),
      );

      const location = { latitude: 59.3293, longitude: 18.0686 };
      await expect(sut.getById(id, user.id)).resolves.toMatchObject({ location });
      await expect(sut.getDetailById(id, user.id)).resolves.toMatchObject({ location });
      const [listed] = await sut.listRecentPage({ limit: 10, userId: user.id });
      expect(listed).toMatchObject({ id, location });
    });

    it('places a recording with a single fix, which has no track', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const id = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), 'one fix', gps([57.7], [11.97]));

      await expect(sut.getDetailById(id, user.id)).resolves.toMatchObject({
        location: { latitude: 57.7, longitude: 11.97 },
        track_geojson: null,
      });
    });

    it('takes an explicit location over the streams, and changes or clears it later', async () => {
      const { sut, factory } = setup();
      const user = await factory.newUser();
      const plain = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), 'no gps');
      const upload = await db
        .insertInto('upload')
        .values({
          checksum: 'strength',
          original_name: 'Strength workout',
          byte_size: 0,
          storage_path: '',
          user_id: user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const id = await sut.create({
        activity: {
          upload_id: upload.id,
          user_id: user.id,
          sport: ActivityType.WeightTraining,
          name: 'Legs',
          started_at: new Date('2024-01-02T08:00:00Z'),
          timezone_offset_minutes: 60,
        },
        location: { latitude: -33.8688, longitude: 151.2093 },
        streams: [],
        laps: [],
      });

      await expect(sut.getById(plain, user.id)).resolves.toMatchObject({ location: null });
      await expect(sut.getById(id, user.id)).resolves.toMatchObject({
        location: { latitude: -33.8688, longitude: 151.2093 },
      });

      await sut.setLocation(id, { latitude: 48.8566, longitude: 2.3522 });
      await expect(sut.getById(id, user.id)).resolves.toMatchObject({
        location: { latitude: 48.8566, longitude: 2.3522 },
      });
      await sut.setLocation(id, null);
      await expect(sut.getById(id, user.id)).resolves.toMatchObject({ location: null });
    });
  });
});
