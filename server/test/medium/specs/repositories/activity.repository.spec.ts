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

  it('creates, reads, updates, and deletes an activity', async () => {
    const { sut, factory } = setup();
    const user = await factory.newUser();
    const id = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), 'morning run');

    await expect(sut.getById(id, user.id)).resolves.toMatchObject({ id, name: 'morning run' });
    await expect(sut.update(id, { name: 'updated run' }, user.id)).resolves.toMatchObject({ name: 'updated run' });
    await expect(sut.listRecentPage({ limit: 10, userId: user.id })).resolves.toHaveLength(1);

    await sut.delete(id);
    await expect(sut.getById(id, user.id)).resolves.toBeUndefined();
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
