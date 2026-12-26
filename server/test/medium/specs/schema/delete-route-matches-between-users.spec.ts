import { type Kysely, sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { StreamType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { down, up } from 'src/schema/migrations/1797610000000-DeleteRouteMatchesBetweenUsers';
import type { ActivityStreamInput, KondisDatabase, KondisTransaction } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const TRACK: ActivityStreamInput[] = [
  { type: StreamType.Latitude, data: Array.from({ length: 40 }, (_, index) => 57.7 + index * 0.001) },
  { type: StreamType.Longitude, data: Array.from({ length: 40 }, () => 12.47) },
];

type Pair = { activity_id: string; matched_activity_id: string };

const pairsOf = (...ids: string[]): Pair[] =>
  ids.flatMap((id) => ids.map((matched) => ({ activity_id: id, matched_activity_id: matched })));

const sorted = (pairs: Pair[]) =>
  pairs.toSorted((a, b) =>
    `${a.activity_id} ${a.matched_activity_id}`.localeCompare(`${b.activity_id} ${b.matched_activity_id}`),
  );

describe('DeleteRouteMatchesBetweenUsers migration', () => {
  let db: KondisDatabase;
  let own: string[];
  let theirs: string[];

  beforeAll(() => {
    db = createMediumTestDatabase();
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    const factory = createMediumFactory(db);
    const [user, other] = [await factory.newUser(), await factory.newUser()];
    const activity = (userId: string, day: number, streams = TRACK) =>
      factory.newActivity(userId, new Date(Date.UTC(2026, 11, day, 6)), `Run ${day}`, streams);
    own = [await activity(user.id, 1), await activity(user.id, 2)];
    theirs = [await activity(other.id, 3), await activity(other.id, 4), await activity(other.id, 5)];
    await activity(other.id, 6, []);
    await migrate(down);
  });

  // Every other test expects a migrated database.
  afterEach(async () => {
    const { rows } = await sql`SELECT FROM pg_trigger WHERE tgname = 'activity_route_match_same_user'`.execute(db);
    if (rows.length === 0) {
      await migrate();
    }
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const migrate = (step: typeof up = up) => db.transaction().execute((trx) => step(trx as unknown as Kysely<unknown>));

  /**
  Stores the pairs that the previous server does, which matches everyone's activities, in both directions.
  */
  const storePairsBetweenUsers = (executor: KondisDatabase | KondisTransaction = db) =>
    executor
      .insertInto('activity_route_match')
      .values(pairsOf(...own, ...theirs))
      .onConflict((conflict) => conflict.doNothing())
      .execute();

  const storedPairs = async (executor: KondisDatabase | KondisTransaction = db) =>
    sorted(await executor.selectFrom('activity_route_match').selectAll().execute());

  /**
  Every row of every other table, with the transaction that wrote it: a row that is written again without a change
  counts as changed.
  */
  const otherTables = async () => {
    const { rows: tables } = await sql<{ name: string }>`
      SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename NOT IN ('activity_route_match', 'spatial_ref_sys')
      ORDER BY tablename
    `.execute(db);
    const contents: Record<string, unknown[]> = {};
    for (const { name } of tables) {
      const { rows } = await sql`
        SELECT stored.xmin::text AS written_by, to_jsonb(stored) AS row
        FROM ${sql.table(name)} AS stored
        ORDER BY to_jsonb(stored)::text
      `.execute(db);
      contents[name] = rows;
    }
    return contents;
  };

  const countWaiting = async () => {
    const { rows } = await sql<{ waiting: number }>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
    `.execute(db);
    return rows[0].waiting;
  };

  it('deletes the pairs of two users in both directions and nothing else, once and for all', async () => {
    await storePairsBetweenUsers();
    await expect(storedPairs()).resolves.toHaveLength(25);
    const before = await otherTables();
    expect(before.activity).toHaveLength(6);

    await migrate();
    const kept = sorted([...pairsOf(...own), ...pairsOf(...theirs)]);
    await expect(storedPairs()).resolves.toEqual(kept);
    await expect(otherTables()).resolves.toEqual(before);

    // Reverting puts nothing back, and then nothing is left to delete.
    await migrate(down);
    await expect(storedPairs()).resolves.toEqual(kept);
    await migrate();
    await expect(storedPairs()).resolves.toEqual(kept);
    await expect(otherTables()).resolves.toEqual(before);
  });

  it('leaves everything in place when it is interrupted', async () => {
    await storePairsBetweenUsers();
    const before = await storedPairs();

    const interrupted = db.transaction().execute(async (trx) => {
      await up(trx as unknown as Kysely<unknown>);
      await expect(storedPairs(trx)).resolves.toHaveLength(13);
      await sql`SELECT 1 / 0`.execute(trx);
    });

    await expect(interrupted).rejects.toThrow('division by zero');
    await expect(storedPairs()).resolves.toEqual(before);
  });

  it('lets matches be read while it runs, and waits for a change to an activity instead of a deadlock', async () => {
    await storePairsBetweenUsers();
    const activities = new ActivityRepository(db);
    // Stored last, so without its lock the migration would already have the first rows of the other direction.
    const edited = theirs[2];

    let migration: Promise<void> | undefined;
    await db.transaction().execute(async (trx) => {
      // Halfway through what a change of sport does: one direction is removed, the other is not yet.
      await trx.deleteFrom('activity_route_match').where('activity_id', '=', edited).execute();
      migration = migrate();
      await vi.waitFor(async () => expect(await countWaiting()).toBe(1), { timeout: 10_000 });
      await expect(activities.listMatchedRoutes(own[1])).resolves.toHaveLength(5);
      await trx.deleteFrom('activity_route_match').where('matched_activity_id', '=', edited).execute();
    });

    await expect(migration).resolves.toBeUndefined();
    await expect(storedPairs()).resolves.toEqual(sorted([...pairsOf(...own), ...pairsOf(theirs[0], theirs[1])]));
  });

  it('keeps out what the previous server stores after it, or was storing when it began', async () => {
    let migration: Promise<void> | undefined;
    await db.transaction().execute(async (trx) => {
      await storePairsBetweenUsers(trx);
      migration = migrate();
      await vi.waitFor(async () => expect(await countWaiting()).toBe(1), { timeout: 10_000 });
    });
    await migration;
    const kept = sorted([...pairsOf(...own), ...pairsOf(...theirs)]);
    await expect(storedPairs()).resolves.toEqual(kept);

    // Its job stores what belongs to one user, and does not fail over the rest.
    await db.deleteFrom('activity_route_match').execute();
    await storePairsBetweenUsers();
    await expect(storedPairs()).resolves.toEqual(kept);
  });
});
