import { type ControlledTransaction, sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { DB } from 'src/db/schema';
import { ActivityType, StreamType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import type { ActivityStreamInput, KondisDatabase, KondisTransaction } from 'src/types';

import { createMediumFactory, defaultMetrics } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const TRACK: ActivityStreamInput[] = [
  { type: StreamType.Latitude, data: Array.from({ length: 40 }, (_, index) => 57.7 + index * 0.001) },
  { type: StreamType.Longitude, data: Array.from({ length: 40 }, () => 12.47) },
];

// Two activities on the same route have a match in each direction, and changing either removes both. Each test holds
// the matches that both have with a third activity, which stops the two changes halfway, and then lets them go on.
describe('changing two activities on the same route at once', () => {
  let db: KondisDatabase;
  let sut: ActivityRepository;
  let hold: ControlledTransaction<DB>;
  let third: string;
  let changed: [string, string];

  const CHANGES = [
    {
      change: 'parsing their files again',
      apply: (id: string, trx: KondisTransaction) =>
        sut.replaceRecording(
          id,
          { sport: ActivityType.Run, timezoneOffsetMinutes: 0, streams: TRACK, laps: [], metrics: defaultMetrics },
          trx,
        ),
    },
    {
      change: 'editing them',
      apply: (id: string, trx: KondisTransaction) => sut.update(id, { sport: ActivityType.Ride }, undefined, trx),
    },
    {
      change: 'deleting them',
      apply: async (id: string, trx: KondisTransaction) => {
        await sut.removeRouteMatches(id, trx);
        await trx
          .deleteFrom('upload')
          .where('id', '=', (eb) => eb.selectFrom('activity').select('upload_id').where('activity.id', '=', id))
          .execute();
      },
    },
  ];

  const HELD = [
    { direction: 'of theirs with the third', column: 'activity_id', other: 'matched_activity_id' },
    { direction: 'of the third with them', column: 'matched_activity_id', other: 'activity_id' },
  ] as const;

  beforeAll(() => {
    db = createMediumTestDatabase();
    sut = new ActivityRepository(db);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    const factory = createMediumFactory(db);
    const { id: userId } = await factory.newUser();
    const ids: string[] = [];
    for (const day of [1, 2, 3]) {
      ids.push(await factory.newActivity(userId, new Date(Date.UTC(2026, 11, day, 6)), `Run ${day}`, TRACK));
    }
    // The first in order, so that its matches are the first that a change comes to.
    const [first, ...others] = ids.toSorted();
    third = first;
    changed = others as [string, string];
    await expect(matches()).resolves.toHaveLength(9);
    hold = await db.startTransaction().execute();
  });

  afterEach(async () => {
    // Left open only by a test that failed.
    if (!hold.isCommitted) {
      await hold.rollback().execute();
    }
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const matches = () => db.selectFrom('activity_route_match').select(['activity_id', 'matched_activity_id']).execute();

  const countBlocked = async () => {
    const { rows } = await sql<{ blocked: number }>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
    `.execute(db);
    return rows[0].blocked;
  };

  it.each(CHANGES.flatMap((change) => HELD.map((held) => ({ ...change, ...held }))))(
    'does not end $change in a deadlock when both wait for a match $direction',
    async ({ apply, column, other }) => {
      const { length } = await hold
        .selectFrom('activity_route_match')
        .select(column)
        .where(column, 'in', changed)
        .where(other, '=', third)
        .forUpdate()
        .execute();
      expect(length).toBe(2);

      const changes = Promise.allSettled(
        changed.map((id) =>
          db.transaction().execute(async (trx) => {
            await sut.getByIdForUpdate(id, undefined, trx);
            await apply(id, trx);
          }),
        ),
      );
      await expect.poll(countBlocked).toBe(2);
      await hold.commit().execute();

      await expect(changes).resolves.toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }]);
      await expect(matches()).resolves.toEqual([{ activity_id: third, matched_activity_id: third }]);
    },
  );
});
