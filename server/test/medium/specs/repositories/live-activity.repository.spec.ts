import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ActivityType } from 'src/enum';
import { LiveActivityRepository } from 'src/repositories/live-activity.repository';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const at = (sequence: number) => new Date(Date.UTC(2026, 7, 17, 8, 0, sequence));
const batch = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => ({
    sequence: from + index,
    recordedAt: at(from + index),
    latitude: 57 + (from + index) / 1000,
    longitude: -11 - (from + index) / 1000,
    altitude: 12.5,
    accuracyMeters: 5,
  }));

const start = async (db: KondisDatabase) => {
  const user = await createMediumFactory(db).newUser();
  const sut = new LiveActivityRepository(db);
  const { id } = await sut.create({
    userId: user.id,
    clientSessionId: crypto.randomUUID(),
    sport: ActivityType.Run,
    startedAt: at(0),
  });
  return { sut, id };
};

describe(LiveActivityRepository.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(async () => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('gives two simultaneous starts of a session the same recording', async () => {
    const user = await createMediumFactory(db).newUser();
    const sut = new LiveActivityRepository(db);
    const input = { userId: user.id, clientSessionId: crypto.randomUUID(), sport: ActivityType.Run, startedAt: at(0) };

    const [first, second] = await Promise.all([sut.create(input), sut.create(input)]);

    expect(second.id).toBe(first.id);
  });

  it('stores idempotent points and only resolves an active, unexpired public token', async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const sut = new LiveActivityRepository(db);
    const workout = await sut.create({
      userId: user.id,
      clientSessionId: crypto.randomUUID(),
      sport: ActivityType.Run,
      startedAt: new Date('2026-08-17T08:00:00.000Z'),
    });

    await sut.appendPoints(
      workout.id,
      [
        {
          sequence: 1,
          recordedAt: new Date('2026-08-17T08:00:10.000Z'),
          latitude: 57.7,
          longitude: 11.9,
          altitude: null,
          accuracyMeters: 5,
        },
      ],
      10,
      12.5,
    );
    await sut.appendPoints(
      workout.id,
      [
        {
          sequence: 1,
          recordedAt: new Date('2026-08-17T08:00:10.000Z'),
          latitude: 57.7,
          longitude: 11.9,
          altitude: null,
          accuracyMeters: 5,
        },
      ],
      10,
      12.5,
    );
    await sut.setShareToken(workout.id, 'token-hash', new Date(Date.now() + 60_000));

    await expect(sut.getRoute(workout.id, 0, 1)).resolves.toEqual([[11.9, 57.7]]);
    await expect(sut.getById(workout.id, user.id)).resolves.toMatchObject({
      last_sequence: 1,
      distance_meters: 12.5,
    });
    await expect(sut.getByShareTokenHash('token-hash')).resolves.toMatchObject({ id: workout.id });

    await sut.updateProgress(workout.id, 'ended', 10, 12.5);
    await expect(sut.getByShareTokenHash('token-hash')).resolves.toMatchObject({ id: workout.id });
  });

  describe('batches of points', () => {
    it('follows the newest point through resent, overlapping and late batches', async () => {
      const { sut, id } = await start(db);

      const appended = await sut.appendPoints(id, batch(1, 5).toReversed(), 5, 50);
      expect(appended).toMatchObject({
        last_sequence: 5,
        last_point_at: at(5),
        elapsed_seconds: 5,
        distance_meters: 50,
      });

      const moved = batch(4, 8).map((point) => ({ ...point, latitude: 0, recordedAt: at(point.sequence + 100) }));
      await expect(sut.appendPoints(id, moved, 8, 80)).resolves.toMatchObject({
        last_sequence: 8,
        last_point_at: at(108),
      });
      await expect(sut.appendPoints(id, moved, 9, 81)).resolves.toMatchObject({
        last_sequence: 8,
        last_point_at: at(108),
        elapsed_seconds: 9,
      });

      await sut.appendPoints(id, batch(12, 13), 13, 130);
      await expect(sut.appendPoints(id, batch(9, 11), 13, 130)).resolves.toMatchObject({
        last_sequence: 13,
        last_point_at: at(13),
      });

      const route = await sut.getRoute(id, 0, 13);
      expect(route).toHaveLength(13);
      // The points stored first stay.
      expect(route[3]).toEqual([-11.004, 57.004]);
      expect(route[7]).toEqual([-11.008, 0]);
      await expect(sut.getRoute(id, 9, 11)).resolves.toEqual([
        [-11.01, 57.01],
        [-11.011, 57.011],
      ]);
      await expect(sut.getRoute(id, 13, 13)).resolves.toEqual([]);
    });

    it('rounds the route to about 0.1 m and stores the points as they were sent', async () => {
      const { sut, id } = await start(db);
      const sent = batch(1, 4).map((point) => ({
        ...point,
        latitude: 57.123456789 + point.sequence - 1,
        longitude: -11.987654321 - point.sequence + 1,
      }));
      await sut.appendPoints(id, sent, 4, 40);

      const route = await sut.getRoute(id, 0, 4);
      expect(route).toEqual([
        [-11.987654, 57.123457],
        [-12.987654, 58.123457],
        [-13.987654, 59.123457],
        [-14.987654, 60.123457],
      ]);
      // A follower appends what is new to what it already has.
      expect([...(await sut.getRoute(id, 0, 2)), ...(await sut.getRoute(id, 2, 4))]).toEqual(route);

      const stored = await db
        .selectFrom('live_activity_point')
        .select(['latitude', 'longitude'])
        .where('live_activity_id', '=', id)
        .orderBy('sequence')
        .execute();
      expect(stored).toEqual(sent.map(({ latitude, longitude }) => ({ latitude, longitude })));
    });

    it('keeps the newest point when batches are stored at the same time', async () => {
      const { sut, id } = await start(db);

      await Promise.all([1, 6, 11, 16, 21].map((from) => sut.appendPoints(id, batch(from, from + 4), 25, 250)));

      await expect(sut.getById(id)).resolves.toMatchObject({ last_sequence: 25, last_point_at: at(25) });
      await expect(sut.getRoute(id, 0, 25)).resolves.toHaveLength(25);
    });

    it('does not bring back a recording that was discarded in the meantime', async () => {
      const { sut, id } = await start(db);
      await sut.updateProgress(id, 'discarded', 1, 1);

      await expect(sut.appendPoints(id, batch(1, 2), 2, 2)).resolves.toMatchObject({ status: 'discarded' });
    });
  });
});
