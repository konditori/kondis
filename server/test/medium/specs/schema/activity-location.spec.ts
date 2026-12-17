import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { StreamType } from 'src/enum';
import { down, up } from 'src/schema/migrations/1797465778860-AddActivityLocation';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

class Rollback extends Error {}

describe('AddActivityLocation migration', () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('places existing activities at their first GPS fix, and rolls back', async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const started = new Date('2024-01-01T08:00:00Z');
    const route = await factory.newActivity(user.id, started, 'route', [
      { type: StreamType.Latitude, data: [NaN, 59.3293, 59.33] },
      { type: StreamType.Longitude, data: [18, 18.0686, 18.07] },
    ]);
    const single = await factory.newActivity(user.id, started, 'single', [
      { type: StreamType.Latitude, data: [57.7] },
      { type: StreamType.Longitude, data: [11.97] },
    ]);
    const indoor = await factory.newActivity(user.id, started, 'indoor', [{ type: StreamType.Heartrate, data: [120] }]);

    let backfilled: { id: string; latitude: number | null; longitude: number | null }[] = [];
    await db
      .transaction()
      .execute(async (trx) => {
        const migrationDb = trx as unknown as Kysely<unknown>;
        await down(migrationDb);
        const { rows: columns } = await sql<{ count: number }>`
          SELECT count(*)::integer AS count FROM information_schema.columns
          WHERE table_name = 'activity' AND column_name = 'location'
        `.execute(trx);
        expect(columns[0]?.count).toBe(0);

        await up(migrationDb);
        const { rows } = await sql<{ id: string; latitude: number | null; longitude: number | null }>`
          SELECT id, ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude FROM activity
        `.execute(trx);
        backfilled = rows;
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) {
          throw error;
        }
      });

    const byId = new Map(backfilled.map((row) => [row.id, row]));
    expect(byId.get(route)).toMatchObject({ latitude: 59.3293, longitude: 18.0686 });
    expect(byId.get(single)).toMatchObject({ latitude: 57.7, longitude: 11.97 });
    expect(byId.get(indoor)).toMatchObject({ latitude: null, longitude: null });
  });
});
