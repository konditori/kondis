import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDatabase } from 'src/db/database';
import { ConsoleLogger } from 'src/logger';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { down, up } from 'src/schema/migrations/1797590000000-ReduceActivityWriteCost';
import type { KondisDatabase, KondisTransaction } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, getTestDatabaseConfig, resetMediumTestDatabase } from 'test/medium/test-db';

class Rollback extends Error {}

const contents = async (trx: KondisTransaction) => {
  const { rows } = await sql<{ row: unknown }>`SELECT to_jsonb(activity) AS row FROM activity ORDER BY id`.execute(trx);
  return rows.map(({ row }) => row);
};

const storedApart = async (trx: KondisTransaction) => {
  const { rows } = await sql<{ track: boolean; shape: boolean }>`
    SELECT
      pg_column_toast_chunk_id(track) IS NOT NULL AS track,
      pg_column_toast_chunk_id(route_shape) IS NOT NULL AS shape
    FROM activity
    WHERE track IS NOT NULL
  `.execute(trx);
  return rows;
};

// Until this many connections wait for the activities.
const waiting = async (db: KondisDatabase, count: number) => {
  await vi.waitFor(
    async () => {
      const { rows } = await sql<{ count: number }>`
        SELECT count(*)::int AS count
        FROM pg_locks
        WHERE NOT granted
          AND relation = 'activity'::regclass
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      `.execute(db);
      expect(rows[0].count).toBe(count);
    },
    { timeout: 30_000 },
  );
};

const indexes = async (trx: KondisDatabase | KondisTransaction) => {
  const { rows } = await sql<{ name: string }>`
    SELECT indexname AS name
    FROM pg_indexes
    WHERE tablename IN ('activity', 'activity_best_effort', 'notification')
    ORDER BY indexname
  `.execute(trx);
  return rows.map(({ name }) => name);
};

describe('ReduceActivityWriteCost migration', () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('stores the tracks of existing activities apart and changes nothing in them, and rolls back', async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const outdoor = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), 'outdoor');
    await factory.newActivity(user.id, new Date('2024-01-02T08:00:00Z'), 'indoor');

    await db
      .transaction()
      .execute(async (trx) => {
        const migrationDb = trx as unknown as Kysely<unknown>;
        const migrated = await indexes(trx);
        await down(migrationDb);
        expect(await indexes(trx)).not.toEqual(migrated);

        // About 5 kB of track, and a shape: small enough to stay in the row as PostGIS stores them by default.
        await sql`
          UPDATE activity
          SET track = (
            SELECT ST_MakeLine(ST_SetSRID(ST_MakePoint(18 + i / 1000.0, 59 + sin(i) / 100), 4326) ORDER BY i)::geography
            FROM generate_series(1, 300) AS i
          )
          WHERE id = ${outdoor}
        `.execute(trx);
        expect(await storedApart(trx)).toEqual([{ track: false, shape: false }]);
        const before = await contents(trx);

        await up(migrationDb);
        expect(await storedApart(trx)).toEqual([{ track: true, shape: true }]);
        expect(await contents(trx)).toEqual(before);
        expect(await indexes(trx)).toEqual(migrated);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) {
          throw error;
        }
      });
  });

  // pg_dump and server exports take their snapshot first and read the activities later, so they may wait for the
  // migration in between.
  it('leaves the activities visible to a snapshot taken before it commits', async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const id = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00Z'), 'outdoor');

    const migrate = (step: typeof up) => db.transaction().execute((trx) => step(trx as unknown as Kysely<unknown>));
    await migrate(down);
    let migrated = false;
    try {
      await db
        .transaction()
        .setIsolationLevel('repeatable read')
        .setAccessMode('read only')
        .execute(async (snapshot) => {
          await sql`SELECT name FROM kysely_migrations LIMIT 1`.execute(snapshot);
          await migrate(up);
          migrated = true;
          expect(await snapshot.selectFrom('activity').select('id').execute()).toEqual([{ id }]);
        });
    } finally {
      if (!migrated) {
        await migrate(up);
      }
    }
  });

  // While it migrates, the previous server still reads best efforts, images and streams together with their
  // activities. Each of these queries has its first table and waits for the activities behind the migration. Only the
  // last upgrade has to start again: an older migration takes the activities before the others are locked.
  it.each([
    { from: '1797540000000-AddTakeoutImportSource', retried: false },
    { from: '1797580000000-DropVectorChord', retried: false },
    { from: '1797461953481-QualifyRouteFunctions', retried: true },
  ])('upgrades from $from while the previous server reads', { timeout: 120_000 }, async ({ from, retried }) => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn');
    const name = `kondis_upgrade_${crypto.randomUUID().replaceAll('-', '')}`;
    await sql`CREATE DATABASE ${sql.id(name)}`.execute(db);
    const upgraded = createDatabase({ ...getTestDatabaseConfig(), database: name });
    try {
      const repository = new DatabaseRepository(upgraded);
      await repository.migrateTo(from);

      let migration: Promise<void> | undefined;
      let reads: Promise<unknown>[] = [];
      await upgraded.transaction().execute(async (trx) => {
        await sql`SELECT count(*) FROM activity`.execute(trx);
        migration = repository.runMigrations();
        await waiting(upgraded, 1);
        reads = ['activity_best_effort', 'activity_image', 'activity_stream', 'notification'].map((table) =>
          sql`SELECT count(*) FROM ${sql.table(table)} JOIN activity ON activity.id = activity_id`.execute(upgraded),
        );
        await waiting(upgraded, 1 + reads.length);
      });
      await Promise.all([migration, ...reads]);
      expect(await indexes(upgraded)).toEqual(await indexes(db));
      expect(warn.mock.calls.length > 0).toBe(retried);
    } finally {
      warn.mockRestore();
      await upgraded.destroy();
      await sql`DROP DATABASE ${sql.id(name)}`.execute(db);
    }
  });
});
