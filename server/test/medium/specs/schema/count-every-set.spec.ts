import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { down, up } from 'src/schema/migrations/1797509935130-CountEverySetInStrengthSummaries';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

class Rollback extends Error {}

describe('CountEverySetInStrengthSummaries migration', () => {
  let db: ReturnType<typeof createMediumTestDatabase>;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('counts warm-ups and failed sets in stored summaries, and rolls back', async () => {
    const user = await createMediumFactory(db).newUser();
    // The lifter's own squat: other specs truncate users with CASCADE, which also clears the built-in exercises.
    const { id: exerciseId } = await db
      .insertInto('exercise')
      .values({ user_id: user.id, name: 'Squat', equipment: 'barbell', measure: 'weight_reps', category: 'legs' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const workoutId = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    const read = (executor: typeof db) =>
      sql<{ summary: Record<string, unknown> }>`SELECT summary FROM strength_workout WHERE id = ${workoutId}`
        .execute(executor)
        .then(({ rows }) => rows[0]?.summary);
    const top = [{ exerciseId, exerciseName: 'Squat', weightKg: 82.5, reps: 5 }];

    await expect(
      db.transaction().execute(async (trx) => {
        const migrationDb = trx as unknown as Kysely<unknown>;
        await sql`
          INSERT INTO strength_workout (id, user_id, name, status, started_at, summary)
          VALUES (${workoutId}, ${user.id}, 'Evening workout', 'active', now(), ${JSON.stringify({
            durationSeconds: 1800,
            exerciseCount: 1,
            workingSets: 1,
            reps: 5,
            volumeKg: 412.5,
            recordCount: 0,
            topSets: top,
          })}::jsonb)
        `.execute(trx);
        await sql`
          INSERT INTO strength_block (id, workout_id, exercise_id, position, client_updated_at)
          VALUES (${blockId}, ${workoutId}, ${exerciseId}, 1, now())
        `.execute(trx);
        const sets: [kind: string, weightKg: number, reps: number, failed: boolean, done: boolean][] = [
          ['warmup', 20, 5, false, true],
          ['working', 82.5, 5, false, true],
          ['working', 82.5, 4, true, true],
          // Never checked off: not lifted, so counted nowhere.
          ['working', 82.5, 5, false, false],
        ];
        for (const [index, [kind, weightKg, reps, failed, done]] of sets.entries()) {
          await sql`
            INSERT INTO strength_set (id, block_id, position, kind, weight_kg, reps, failed, completed_at, client_updated_at)
            VALUES (${crypto.randomUUID()}, ${blockId}, ${index + 1}, ${kind}, ${weightKg}, ${reps}, ${failed},
              ${done ? sql`now()` : null}, now())
          `.execute(trx);
        }

        await up(migrationDb);
        expect(await read(trx)).toEqual({
          durationSeconds: 1800,
          exerciseCount: 1,
          setCount: 3,
          workingSets: 2,
          reps: 14,
          volumeKg: 842.5,
          recordCount: 0,
          topSets: top,
        });

        await down(migrationDb);
        expect(await read(trx)).toEqual({
          durationSeconds: 1800,
          exerciseCount: 1,
          workingSets: 1,
          reps: 5,
          volumeKg: 412.5,
          recordCount: 0,
          topSets: top,
        });
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });
});
