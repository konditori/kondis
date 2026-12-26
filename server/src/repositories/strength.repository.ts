import { sql, type Insertable, type Updateable } from 'kysely';

import { ActivityType } from 'src/enum';

import type { StrengthBlock, StrengthSet } from 'src/db/schema';
import type { ExerciseTable } from 'src/schema/tables/exercise.table';
import type { StrengthExercisePreferenceTable } from 'src/schema/tables/strength-exercise-preference.table';
import type { StrengthImportTable } from 'src/schema/tables/strength-import.table';
import type { StrengthPreferenceTable } from 'src/schema/tables/strength-preference.table';
import type { StrengthRecordTable } from 'src/schema/tables/strength-record.table';
import type { StrengthRoutineTable } from 'src/schema/tables/strength-routine.table';
import type { StrengthWorkoutTable } from 'src/schema/tables/strength-workout.table';
import { MAX_E1RM_REPS, type E1rmFormula } from 'src/strength/calc';
import type { Gym } from 'src/strength/gyms';
import type { KondisDatabase, KondisExecutor } from 'src/types';

/**
Pass objects and arrays to jsonb columns as text; node-postgres would turn an array into a Postgres array.
*/
const jsonb = (value: unknown) => sql<never>`${JSON.stringify(value)}::jsonb`;
const hasValues = (set: object) => Object.values(set).some((value) => value !== undefined);

// Rows of one multi-row insert: well under PostgreSQL's 65,535 parameters for the widest strength table.
const INSERT_CHUNK_ROWS = 1000;

// Where the previous session of a lift is looked for first: a month or two of training.
const RECENT_WORKOUTS = 20;

const exerciseColumns = [
  'exercise.id',
  'exercise.user_id',
  'exercise.key',
  'exercise.name',
  'exercise.equipment',
  'exercise.measure',
  'exercise.category',
  'exercise.unilateral',
  'exercise.archived_at',
  'pref.rest_seconds',
  'pref.increment_kg',
  'pref.bar_kg',
  'pref.effort',
  'pref.warmup_scheme',
  'pref.sticky_note',
  sql<boolean>`pref.user_id IS NOT NULL`.as('has_preference'),
] as const;

// Which finished workouts a lifter has, and which revision of each. The order does not matter, and a workout that comes,
// goes or changes gives another number. Taking the hash of one out and putting another in is the same operation.
const workoutHash = (id: string, revision: number) => sql`uuid_hash_extended(${id}::uuid, ${revision}::bigint)`;
const finishedWorkoutsHash = (userId: string) => sql<string>`(
  SELECT coalesce(bit_xor(uuid_hash_extended(id, revision)), 0)::text FROM strength_workout
  WHERE user_id = ${userId}::uuid AND status = 'finished')`;

export type HistorySet = {
  exercise_id: string;
  workout_id: string;
  workout_name: string;
  activity_id: string | null;
  started_at: Date;
  kind: StrengthSet['kind'];
  weight_kg: number | null;
  entered_unit: StrengthSet['entered_unit'];
  reps: number | null;
  duration_seconds: number | null;
  distance_m: number | null;
  rpe: number | null;
  rir: number | null;
  failed: boolean;
};

export type BestSet = { exercise_id: string; weight_kg: number; reps: number };

export class StrengthRepository {
  constructor(private readonly db: KondisDatabase) {}

  // ---------- exercises

  private exercises(userId: string, executor: KondisExecutor = this.db, ids?: readonly string[]) {
    return (
      executor
        .selectFrom('exercise')
        .leftJoin('strength_exercise_preference as pref', (join) =>
          join.onRef('pref.exercise_id', '=', 'exercise.id').on('pref.user_id', '=', userId),
        )
        // How many of the user's finished workouts include each exercise, for a "most used" list.
        .leftJoin(
          (eb) =>
            eb
              .selectFrom('strength_block')
              .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
              .select(['strength_block.exercise_id', sql<string>`count(DISTINCT strength_workout.id)`.as('workouts')])
              .where('strength_workout.user_id', '=', userId)
              .where('strength_workout.status', '=', 'finished')
              .$if(!!ids, (q) => q.where('strength_block.exercise_id', 'in', [...ids!]))
              .groupBy('strength_block.exercise_id')
              .as('usage'),
          (join) => join.onRef('usage.exercise_id', '=', 'exercise.id'),
        )
        .select(exerciseColumns)
        .select(sql<number>`coalesce(usage.workouts, 0)::int`.as('use_count'))
        .where((eb) => eb.or([eb('exercise.user_id', 'is', null), eb('exercise.user_id', '=', userId)]))
        .$if(!!ids, (q) => q.where('exercise.id', 'in', [...ids!]))
    );
  }

  listExercises(userId: string, query?: string, executor?: KondisExecutor) {
    return this.exercises(userId, executor)
      .$if(!!query?.trim(), (q) => q.where('exercise.name', 'ilike', `%${query!.trim()}%`))
      .orderBy('exercise.name')
      .execute();
  }

  getExercise(userId: string, id: string, executor?: KondisExecutor) {
    return this.exercises(userId, executor, [id]).executeTakeFirst();
  }

  getExercises(userId: string, ids: readonly string[], executor?: KondisExecutor) {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }
    return this.exercises(userId, executor, ids).execute();
  }

  /**
  What getExercises finds, without the count over the user's workouts: only the name and what loads the lift.
  */
  getExerciseNames(userId: string, ids: readonly string[], executor: KondisExecutor = this.db) {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('exercise')
      .leftJoin('strength_exercise_preference as pref', (join) =>
        join.onRef('pref.exercise_id', '=', 'exercise.id').on('pref.user_id', '=', userId),
      )
      .select(['exercise.id', 'exercise.name', 'exercise.equipment', 'pref.bar_kg'])
      .where((eb) => eb.or([eb('exercise.user_id', 'is', null), eb('exercise.user_id', '=', userId)]))
      .where('exercise.id', 'in', [...ids])
      .execute();
  }

  async createExercise(values: Insertable<ExerciseTable> & { user_id: string }, executor: KondisExecutor = this.db) {
    const row = await executor.insertInto('exercise').values(values).returning('id').executeTakeFirstOrThrow();
    return row.id;
  }

  updateExercise(userId: string, id: string, values: Updateable<ExerciseTable>) {
    return this.db
      .updateTable('exercise')
      .set(values)
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning('id')
      .executeTakeFirst();
  }

  upsertExercisePreference(
    userId: string,
    exerciseId: string,
    values: Omit<Updateable<StrengthExercisePreferenceTable>, 'user_id' | 'exercise_id' | 'warmup_scheme'> & {
      warmup_scheme?: StrengthExercisePreferenceTable['warmup_scheme'];
    },
  ) {
    const { warmup_scheme, ...rest } = values;
    const set = {
      ...rest,
      ...(warmup_scheme !== undefined && { warmup_scheme: warmup_scheme === null ? null : jsonb(warmup_scheme) }),
    };
    return this.db
      .insertInto('strength_exercise_preference')
      .values({ user_id: userId, exercise_id: exerciseId, ...set })
      .onConflict((conflict) =>
        conflict
          .columns(['user_id', 'exercise_id'])
          .doUpdateSet(hasValues(set) ? set : { effort: sql`strength_exercise_preference.effort` }),
      )
      .execute();
  }

  // ---------- preferences

  getPreferences(userId: string, executor: KondisExecutor = this.db) {
    return executor.selectFrom('strength_preference').selectAll().where('user_id', '=', userId).executeTakeFirst();
  }

  upsertPreferences(
    userId: string,
    defaults: StrengthPreferenceTable['plates'],
    values: Omit<Updateable<StrengthPreferenceTable>, 'user_id' | 'plates' | 'gyms'> & {
      plates?: StrengthPreferenceTable['plates'];
      gyms?: Gym[];
    },
    executor: KondisExecutor = this.db,
  ) {
    const { plates, gyms, ...rest } = values;
    const set = {
      ...rest,
      ...(plates !== undefined && { plates: jsonb(plates) }),
      ...(gyms !== undefined && { gyms: jsonb(gyms) }),
    };
    return executor
      .insertInto('strength_preference')
      .values({
        user_id: userId,
        plates: jsonb(plates ?? defaults),
        ...(gyms !== undefined && { gyms: jsonb(gyms) }),
        ...rest,
      })
      .onConflict((conflict) =>
        conflict.column('user_id').doUpdateSet(hasValues(set) ? set : { plates: sql`strength_preference.plates` }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  // ---------- workouts

  getWorkout(id: string, userId?: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_workout')
      .selectAll()
      .where('id', '=', id)
      .$if(!!userId, (q) => q.where('user_id', '=', userId!))
      .executeTakeFirst();
  }

  /**
  Locks the row so concurrent op batches for one workout apply one after another.
  */
  lockWorkout(id: string, userId: string, executor: KondisExecutor) {
    return executor
      .selectFrom('strength_workout')
      .selectAll()
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
  }

  getActiveWorkout(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_workout')
      .selectAll()
      .where('user_id', '=', userId)
      .where('status', '=', 'active')
      .executeTakeFirst();
  }

  getWorkoutByActivityId(activityId: string) {
    return this.db.selectFrom('strength_workout').selectAll().where('activity_id', '=', activityId).executeTakeFirst();
  }

  async lockHistory(executor: KondisExecutor, userId: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('kondis-strength:' || ${userId}::text, 0))`.execute(
      executor,
    );
  }

  /**
  Takes the lock of lockHistory for an import that writes a batch of workouts per transaction, and lets the
  transaction commit without waiting for the disk. A crash can lose the last fraction of a second of those commits; the import's
  job then runs again and adds the workouts that are missing, as it skips the ones already there. The import's own
  last commits wait for the disk, and so does everything committed before them.
  */
  async lockHistoryForImport(executor: KondisExecutor, userId: string) {
    await sql`SELECT
      set_config('synchronous_commit', 'off', true),
      pg_advisory_xact_lock(hashtextextended('kondis-strength:' || ${userId}::text, 0))`.execute(executor);
  }

  // The start times, in milliseconds, of the lifter's finished workouts that start at one of `starts`.
  async finishedStartsAmong(executor: KondisExecutor, userId: string, starts: readonly Date[]): Promise<Set<number>> {
    if (starts.length === 0) {
      return new Set();
    }
    const rows = await executor
      .selectFrom('strength_workout')
      .select('started_at')
      .where('user_id', '=', userId)
      .where('status', '=', 'finished')
      .where('started_at', 'in', starts)
      .execute();
    return new Set(rows.map(({ started_at }) => new Date(started_at).getTime()));
  }

  // ---------- StrengthLog imports. Progress goes through the pool, never an import transaction,
  // so the upload page sees each workout as it lands.

  async createImport(values: Insertable<StrengthImportTable>) {
    await this.db.insertInto('strength_import').values(values).execute();
  }

  getImport(userId: string, id: string) {
    return this.db
      .selectFrom('strength_import')
      .select(['id', 'status', 'total', 'processed', 'duplicates'])
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
  }

  async updateImport(id: string, values: Updateable<StrengthImportTable>) {
    await this.db.updateTable('strength_import').set(values).where('id', '=', id).execute();
  }

  getWorkoutByLiveActivityId(liveActivityId: string) {
    return this.db
      .selectFrom('strength_workout')
      .selectAll()
      .where('live_activity_id', '=', liveActivityId)
      .executeTakeFirst();
  }

  createWorkout(executor: KondisExecutor, values: Insertable<StrengthWorkoutTable>) {
    return executor.insertInto('strength_workout').values(values).returningAll().executeTakeFirstOrThrow();
  }

  async insertWorkouts(executor: KondisExecutor, workouts: readonly Insertable<StrengthWorkoutTable>[]) {
    if (workouts.length > 0) {
      await executor
        .insertInto('strength_workout')
        .values(
          workouts.map(({ summary, ...rest }) => ({
            ...rest,
            ...(summary !== undefined && { summary: summary === null ? null : jsonb(summary) }),
          })),
        )
        .execute();
    }
  }

  updateWorkout(
    executor: KondisExecutor,
    id: string,
    values: Omit<Updateable<StrengthWorkoutTable>, 'summary'> & { summary?: StrengthWorkoutTable['summary'] },
  ) {
    const { summary, ...rest } = values;
    return executor
      .updateTable('strength_workout')
      .set({ ...rest, ...(summary !== undefined && { summary: summary === null ? null : jsonb(summary) }) })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  listFinishedWorkouts(userId: string, limit: number, before?: { startedAt: Date; id: string }) {
    return this.db
      .selectFrom('strength_workout')
      .select(['id', 'name', 'started_at', 'activity_id', 'summary'])
      .where('user_id', '=', userId)
      .where('status', '=', 'finished')
      .$if(!!before, (q) =>
        q.where((eb) =>
          eb.or([
            eb('started_at', '<', before!.startedAt),
            eb.and([eb('started_at', '=', before!.startedAt), eb('id', '<', before!.id)]),
          ]),
        ),
      )
      .orderBy('started_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .execute();
  }

  listBlocks(workoutId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_block')
      .selectAll()
      .where('workout_id', '=', workoutId)
      .orderBy('position')
      .orderBy('id')
      .execute();
  }

  listSets(workoutId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_set')
      .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
      .selectAll('strength_set')
      .where('strength_block.workout_id', '=', workoutId)
      .orderBy('strength_set.position')
      .orderBy('strength_set.id')
      .execute();
  }

  /**
  Last writer wins on the client's clock. Rows from another workout are never touched.
  */
  async upsertBlock(executor: KondisExecutor, block: StrengthBlock): Promise<boolean> {
    const result = await executor
      .insertInto('strength_block')
      .values(block)
      .onConflict((conflict) =>
        conflict
          .column('id')
          .doUpdateSet((eb) => ({
            exercise_id: eb.ref('excluded.exercise_id'),
            position: eb.ref('excluded.position'),
            superset_key: eb.ref('excluded.superset_key'),
            rest_seconds: eb.ref('excluded.rest_seconds'),
            note: eb.ref('excluded.note'),
            client_updated_at: eb.ref('excluded.client_updated_at'),
          }))
          .where('strength_block.workout_id', '=', block.workout_id)
          .where('strength_block.client_updated_at', '<=', block.client_updated_at),
      )
      .executeTakeFirst();
    return Number(result.numInsertedOrUpdatedRows ?? 0) > 0;
  }

  /**
  The blocks and sets of a workout that is being written whole, as an import does: new rows, each table in one
  statement rather than one per row.
  */
  async insertWorkoutRows(
    executor: KondisExecutor,
    blocks: readonly StrengthBlock[],
    sets: readonly (Omit<StrengthSet, 'note' | 'max_reps' | 'target_rpe'> & {
      note?: string | null;
      max_reps?: boolean;
      target_rpe?: number | null;
    })[],
  ): Promise<void> {
    // A statement takes at most 65,535 parameters, and a set has 20 columns.
    for (let offset = 0; offset < blocks.length; offset += INSERT_CHUNK_ROWS) {
      await executor
        .insertInto('strength_block')
        .values(blocks.slice(offset, offset + INSERT_CHUNK_ROWS))
        .execute();
    }
    for (let offset = 0; offset < sets.length; offset += INSERT_CHUNK_ROWS) {
      await executor
        .insertInto('strength_set')
        .values(sets.slice(offset, offset + INSERT_CHUNK_ROWS))
        .execute();
    }
  }

  async deleteBlock(executor: KondisExecutor, workoutId: string, id: string): Promise<boolean> {
    const result = await executor
      .deleteFrom('strength_block')
      .where('id', '=', id)
      .where('workout_id', '=', workoutId)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  async upsertSet(
    executor: KondisExecutor,
    set: Omit<StrengthSet, 'note' | 'max_reps' | 'target_rpe'> & {
      note?: string | null;
      max_reps?: boolean;
      target_rpe?: number | null;
    },
  ): Promise<boolean> {
    const result = await executor
      .insertInto('strength_set')
      .values(set)
      .onConflict((conflict) =>
        conflict
          .column('id')
          .doUpdateSet((eb) => ({
            block_id: eb.ref('excluded.block_id'),
            position: eb.ref('excluded.position'),
            kind: eb.ref('excluded.kind'),
            weight_kg: eb.ref('excluded.weight_kg'),
            entered_unit: eb.ref('excluded.entered_unit'),
            reps: eb.ref('excluded.reps'),
            duration_seconds: eb.ref('excluded.duration_seconds'),
            distance_m: eb.ref('excluded.distance_m'),
            rpe: eb.ref('excluded.rpe'),
            rir: eb.ref('excluded.rir'),
            failed: eb.ref('excluded.failed'),
            max_reps: set.max_reps === undefined ? eb.ref('strength_set.max_reps') : eb.ref('excluded.max_reps'),
            note: set.note === undefined ? eb.ref('strength_set.note') : eb.ref('excluded.note'),
            completed_at: eb.ref('excluded.completed_at'),
            target_weight_kg: eb.ref('excluded.target_weight_kg'),
            target_reps: eb.ref('excluded.target_reps'),
            target_rpe:
              set.target_rpe === undefined ? eb.ref('strength_set.target_rpe') : eb.ref('excluded.target_rpe'),
            client_updated_at: eb.ref('excluded.client_updated_at'),
          }))
          // A set may move between blocks, but only within its own workout.
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom('strength_block as current_block')
                .innerJoin('strength_block as next_block', 'next_block.workout_id', 'current_block.workout_id')
                .select('current_block.id')
                .whereRef('current_block.id', '=', 'strength_set.block_id')
                .where('next_block.id', '=', set.block_id),
            ),
          )
          .where('strength_set.client_updated_at', '<=', set.client_updated_at),
      )
      .executeTakeFirst();
    return Number(result.numInsertedOrUpdatedRows ?? 0) > 0;
  }

  async deleteSet(executor: KondisExecutor, workoutId: string, id: string): Promise<boolean> {
    const result = await executor
      .deleteFrom('strength_set')
      .where('id', '=', id)
      .where('block_id', 'in', (eb) => eb.selectFrom('strength_block').select('id').where('workout_id', '=', workoutId))
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  /**
  Deletes a workout's sets that were never checked off, and the given blocks.
  */
  async deleteUnfinished(executor: KondisExecutor, workoutId: string, blockIds: readonly string[]): Promise<void> {
    await executor
      .deleteFrom('strength_set')
      .where('completed_at', 'is', null)
      .where('block_id', 'in', (eb) => eb.selectFrom('strength_block').select('id').where('workout_id', '=', workoutId))
      .execute();
    if (blockIds.length > 0) {
      await executor
        .deleteFrom('strength_block')
        .where('workout_id', '=', workoutId)
        .where('id', 'in', [...blockIds])
        .execute();
    }
  }

  /**
  Remembers op ids and returns the ones not seen before, so a retried batch applies once.
  */
  async claimOps(executor: KondisExecutor, workoutId: string, opIds: readonly string[]): Promise<Set<string>> {
    if (opIds.length === 0) {
      return new Set();
    }
    const rows = await executor
      .insertInto('strength_op')
      .values(opIds.map((op_id) => ({ workout_id: workoutId, op_id })))
      .onConflict((conflict) => conflict.columns(['workout_id', 'op_id']).doNothing())
      .returning('op_id')
      .execute();
    return new Set(rows.map((row) => row.op_id));
  }

  clearOps(executor: KondisExecutor, workoutId: string) {
    return executor.deleteFrom('strength_op').where('workout_id', '=', workoutId).execute();
  }

  deleteWorkout(executor: KondisExecutor, id: string) {
    return executor.deleteFrom('strength_workout').where('id', '=', id).execute();
  }

  // ---------- history

  /**
  Every completed set of these exercises from finished workouts, oldest first.
  */
  listHistorySets(
    userId: string,
    exerciseIds: readonly string[],
    excludeWorkoutId?: string,
    executor: KondisExecutor = this.db,
  ): Promise<HistorySet[]> {
    if (exerciseIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('strength_set')
      .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
      .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
      .select([
        'strength_block.exercise_id',
        'strength_workout.id as workout_id',
        'strength_workout.name as workout_name',
        'strength_workout.activity_id',
        'strength_workout.started_at',
        'strength_set.kind',
        'strength_set.weight_kg',
        'strength_set.entered_unit',
        'strength_set.reps',
        'strength_set.duration_seconds',
        'strength_set.distance_m',
        'strength_set.rpe',
        'strength_set.rir',
        'strength_set.failed',
      ])
      .where('strength_workout.user_id', '=', userId)
      .where('strength_workout.status', '=', 'finished')
      .where('strength_block.exercise_id', 'in', [...exerciseIds])
      .where('strength_set.completed_at', 'is not', null)
      .$if(!!excludeWorkoutId, (q) => q.where('strength_workout.id', '!=', excludeWorkoutId!))
      .orderBy('strength_workout.started_at')
      .orderBy('strength_block.position')
      .orderBy('strength_set.position')
      .execute() as Promise<HistorySet[]>;
  }

  /**
  Sets that decide the bests: folding them with addToBests gives what folding every set of listHistorySets gives.
  A set that improves the bests sets a record, so while the records are current those are enough, and there are far
  fewer of them. Leaving out a workout that holds records can bring other sets forward, so its lifts read their sets.
  Weights within a gram of each other are one weight to addToBests, and which of them is given can differ.
  */
  async listBestSets(
    userId: string,
    exerciseIds: readonly string[],
    formula: E1rmFormula,
    excludeWorkoutId?: string,
    executor: KondisExecutor = this.db,
  ): Promise<BestSet[]> {
    if (exerciseIds.length === 0) {
      return [];
    }
    // One statement, so the state, the records and the finished workouts are of one moment. A state without records
    // still gives a row. The rows are those of listBestHistorySets, heaviest first, so that most fold into bests that
    // already have more.
    const { rows } = await sql<(BestSet & { left_out: boolean | null }) | { exercise_id: null }>`
      SELECT r.exercise_id, r.weight_kg, max(r.reps) AS reps,
        bool_or(r.workout_id = ${excludeWorkoutId ?? null}::uuid) AS left_out
      FROM strength_record_state state
      LEFT JOIN strength_record r ON r.user_id = state.user_id AND r.exercise_id = ANY(${[...exerciseIds]}::uuid[])
      WHERE state.user_id = ${userId}::uuid AND state.e1rm_formula = ${formula}
        AND state.workouts = ${finishedWorkoutsHash(userId)}
      GROUP BY r.exercise_id, r.weight_kg, r.reps = 1, r.reps > ${sql.lit(MAX_E1RM_REPS)}
      ORDER BY r.exercise_id, r.weight_kg DESC, max(r.reps) DESC`.execute(executor);
    if (rows.length === 0) {
      return this.listBestHistorySets(userId, exerciseIds, excludeWorkoutId, executor);
    }
    const records = rows.filter((row) => row.exercise_id !== null);
    const leftOut = new Set(records.filter((row) => row.left_out).map((row) => row.exercise_id));
    return [
      ...records.filter((row) => !leftOut.has(row.exercise_id)),
      ...(await this.listBestHistorySets(userId, [...leftOut], excludeWorkoutId, executor)),
    ];
  }

  /**
  The sets of listHistorySets that can decide the bests, oldest first. At one weight only the earliest set with the
  most reps matters, so there is one row per weight, plus one for singles, whose estimated max is not rounded, and one
  for sets too long to have an estimate.
  */
  private async listBestHistorySets(
    userId: string,
    exerciseIds: readonly string[],
    excludeWorkoutId?: string,
    executor: KondisExecutor = this.db,
  ): Promise<BestSet[]> {
    if (exerciseIds.length === 0) {
      return [];
    }
    // The conditions on the set are those of countsForRecords.
    const { rows } = await sql<BestSet>`
      SELECT exercise_id, weight_kg, reps FROM (
        SELECT DISTINCT ON (b.exercise_id, s.weight_kg, s.reps = 1, s.reps > ${sql.lit(MAX_E1RM_REPS)})
          b.exercise_id, s.weight_kg, s.reps, w.started_at, b.position AS block_position, s.position
        FROM strength_workout w
        JOIN strength_block b ON b.workout_id = w.id
        JOIN strength_set s ON s.block_id = b.id
        WHERE w.user_id = ${userId}::uuid AND w.status = 'finished'
          AND b.exercise_id = ANY(${[...exerciseIds]}::uuid[])
          AND w.id IS DISTINCT FROM ${excludeWorkoutId ?? null}::uuid
          AND s.completed_at IS NOT NULL AND s.kind = 'working' AND NOT s.failed AND s.weight_kg > 0 AND s.reps > 0
        ORDER BY b.exercise_id, s.weight_kg, s.reps = 1, s.reps > ${sql.lit(MAX_E1RM_REPS)}, s.reps DESC,
          w.started_at, b.position, s.position
      ) best
      ORDER BY started_at, block_position, position`.execute(executor);
    return rows;
  }

  /**
  The completed sets of the latest finished session of each exercise.
  */
  async listPreviousSessions(
    userId: string,
    exerciseIds: readonly string[],
    excludeWorkoutId?: string,
  ): Promise<HistorySet[]> {
    if (exerciseIds.length === 0) {
      return [];
    }
    // Most lifts were done lately. Only for the others are all their workouts looked at.
    const latest = await this.listLatestSessions(userId, exerciseIds, excludeWorkoutId, RECENT_WORKOUTS);
    const found = new Set(latest.map((row) => row.exercise_id));
    const older = exerciseIds.filter((id) => !found.has(id));
    if (older.length > 0) {
      latest.push(...(await this.listLatestSessions(userId, older, excludeWorkoutId)));
    }
    if (latest.length === 0) {
      return [];
    }
    return this.db
      .selectFrom('strength_set')
      .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
      .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
      .select([
        'strength_block.exercise_id',
        'strength_workout.id as workout_id',
        'strength_workout.name as workout_name',
        'strength_workout.activity_id',
        'strength_workout.started_at',
        'strength_set.kind',
        'strength_set.weight_kg',
        'strength_set.entered_unit',
        'strength_set.reps',
        'strength_set.duration_seconds',
        'strength_set.distance_m',
        'strength_set.rpe',
        'strength_set.rir',
        'strength_set.failed',
      ])
      .where((eb) =>
        eb.or(
          latest.map((row) =>
            eb.and([
              eb('strength_block.exercise_id', '=', row.exercise_id),
              eb('strength_workout.id', '=', row.workout_id),
            ]),
          ),
        ),
      )
      .where('strength_set.completed_at', 'is not', null)
      .orderBy('strength_block.position')
      .orderBy('strength_set.position')
      .execute() as Promise<HistorySet[]>;
  }

  /**
  The latest finished workout with each exercise, of all or only of the lifter's `recent` latest ones.
  */
  private listLatestSessions(
    userId: string,
    exerciseIds: readonly string[],
    excludeWorkoutId?: string,
    recent?: number,
  ) {
    return this.db
      .selectFrom('strength_block')
      .innerJoin(
        (db) =>
          db
            .selectFrom('strength_workout')
            .select(['id', 'started_at'])
            .where('user_id', '=', userId)
            .where('status', '=', 'finished')
            .$if(!!excludeWorkoutId, (q) => q.where('id', '!=', excludeWorkoutId!))
            .$if(recent !== undefined, (q) => q.orderBy('started_at', 'desc').orderBy('id', 'desc').limit(recent!))
            .as('workout'),
        (join) => join.onRef('workout.id', '=', 'strength_block.workout_id'),
      )
      .select(['strength_block.exercise_id', 'workout.id as workout_id'])
      .distinctOn('strength_block.exercise_id')
      .where('strength_block.exercise_id', 'in', [...exerciseIds])
      .orderBy('strength_block.exercise_id')
      .orderBy('workout.started_at', 'desc')
      .orderBy('workout.id', 'desc')
      .execute();
  }

  /**
  The completed sets of the given workouts, for repeating a workout.
  */
  listWorkoutSessions(userId: string, workoutId: string) {
    return this.db
      .selectFrom('strength_set')
      .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
      .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
      .select([
        'strength_block.id as block_id',
        'strength_block.exercise_id',
        'strength_block.superset_key',
        'strength_block.rest_seconds',
        'strength_block.note',
        'strength_set.kind',
        'strength_set.weight_kg',
        'strength_set.entered_unit',
        'strength_set.reps',
        'strength_set.duration_seconds',
        'strength_set.distance_m',
        'strength_set.rpe',
        'strength_set.rir',
      ])
      .where('strength_workout.id', '=', workoutId)
      .where('strength_workout.user_id', '=', userId)
      .orderBy('strength_block.position')
      .orderBy('strength_set.position')
      .execute();
  }

  // ---------- records

  /**
  The sets that can set a record, in the order they were lifted, of the given exercises or of all.
  */
  listFinishedLifts(executor: KondisExecutor, userId: string, exerciseIds?: readonly string[]) {
    return (
      executor
        .selectFrom('strength_set')
        .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
        .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
        .select([
          'strength_set.id',
          'strength_set.block_id',
          'strength_set.position',
          'strength_set.kind',
          'strength_set.weight_kg',
          'strength_set.reps',
          'strength_set.failed',
          'strength_set.completed_at',
          'strength_block.exercise_id',
          'strength_workout.id as workout_id',
        ])
        .where('strength_workout.user_id', '=', userId)
        .where('strength_workout.status', '=', 'finished')
        .$if(!!exerciseIds, (q) => q.where('strength_block.exercise_id', 'in', [...exerciseIds!]))
        // The conditions of countsForRecords.
        .where('strength_set.completed_at', 'is not', null)
        .where('strength_set.kind', '=', 'working')
        .where('strength_set.failed', '=', false)
        .where('strength_set.weight_kg', '>', 0)
        .where('strength_set.reps', '>', 0)
        .orderBy('strength_workout.started_at')
        .orderBy('strength_workout.id')
        .orderBy('strength_block.position')
        .orderBy('strength_block.id')
        .orderBy('strength_set.position')
        .orderBy('strength_set.id')
        .execute()
    );
  }

  // The hash of the finished workouts, to be read before the workouts themselves: see setRecordsCurrent.
  async hashFinishedWorkouts(executor: KondisExecutor, userId: string): Promise<string> {
    const { rows } = await sql<{ workouts: string }>`SELECT ${finishedWorkoutsHash(userId)} AS workouts`.execute(
      executor,
    );
    return rows[0]!.workouts;
  }

  /**
  The hash of the finished workouts when the records are current for them and this formula (StrengthRecordStateTable),
  as they are when there are none.
  */
  async currentRecordsHash(
    executor: KondisExecutor,
    userId: string,
    formula: E1rmFormula,
  ): Promise<string | undefined> {
    const { rows } = await sql<{ workouts: string }>`
      SELECT finished.workouts
      FROM (SELECT ${finishedWorkoutsHash(userId)} AS workouts) finished
      WHERE finished.workouts = (
          SELECT workouts FROM strength_record_state WHERE user_id = ${userId}::uuid AND e1rm_formula = ${formula})
        OR NOT EXISTS (SELECT FROM strength_workout WHERE user_id = ${userId}::uuid AND status = 'finished')`.execute(
      executor,
    );
    return rows[0]?.workouts;
  }

  /**
  Says that the records hold every set that decides the bests of the workouts with this hash, and of a workout that has
  since been finished or edited in this transaction. The hash must be from before those workouts were read. A workout
  deleted meanwhile then leaves a hash that nothing matches, and never one that promises too much.
  */
  async setRecordsCurrent(
    executor: KondisExecutor,
    userId: string,
    formula: E1rmFormula,
    workouts: string,
    changed?: { id: string; from?: number; to: number },
  ): Promise<void> {
    const removed = changed?.from === undefined ? sql`0` : workoutHash(changed.id, changed.from);
    const added = changed ? workoutHash(changed.id, changed.to) : sql`0`;
    await sql`
      INSERT INTO strength_record_state (user_id, e1rm_formula, workouts)
      VALUES (${userId}::uuid, ${formula}, (${workouts}::bigint # ${removed} # ${added})::text)
      ON CONFLICT (user_id) DO UPDATE SET e1rm_formula = excluded.e1rm_formula, workouts = excluded.workouts`.execute(
      executor,
    );
  }

  listUserRecords(executor: KondisExecutor, userId: string, exerciseIds?: readonly string[]) {
    return executor
      .selectFrom('strength_record')
      .selectAll()
      .where('user_id', '=', userId)
      .$if(!!exerciseIds, (q) => q.where('exercise_id', 'in', [...exerciseIds!]))
      .execute();
  }

  async deleteRecords(executor: KondisExecutor, ids: readonly string[]): Promise<void> {
    if (ids.length > 0) {
      await sql`DELETE FROM strength_record WHERE id = ANY(${[...ids]}::uuid[])`.execute(executor);
    }
  }

  async refreshSummaryRecordCounts(executor: KondisExecutor, userId: string) {
    await sql`WITH counts AS (
      SELECT workout_id, count(*)::integer AS total
      FROM strength_record WHERE user_id = ${userId}::uuid GROUP BY workout_id
    ), summaries AS (
      SELECT w.id, coalesce(counts.total, 0) AS total
      FROM strength_workout w LEFT JOIN counts ON counts.workout_id = w.id
      WHERE w.user_id = ${userId}::uuid AND w.status = 'finished'
    )
    UPDATE strength_workout w
    SET summary = jsonb_set(w.summary, '{recordCount}', to_jsonb(summaries.total))
    FROM summaries WHERE w.id = summaries.id AND w.summary IS NOT NULL
      AND (w.summary ->> 'recordCount')::integer IS DISTINCT FROM summaries.total`.execute(executor);
  }

  insertRecords(executor: KondisExecutor, records: Insertable<StrengthRecordTable>[]) {
    if (records.length === 0) {
      return Promise.resolve();
    }
    return executor
      .insertInto('strength_record')
      .values(records)
      .onConflict((conflict) => conflict.columns(['set_id', 'kind']).doNothing())
      .execute()
      .then(() => {});
  }

  /**
  Records in the order of `achieved_at`; those of one moment, such as the kinds of one set, in the order they were set.
  */
  private records(executor: KondisExecutor, direction: 'asc' | 'desc') {
    return executor
      .selectFrom('strength_record')
      .innerJoin('strength_set', 'strength_set.id', 'strength_record.set_id')
      .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
      .selectAll('strength_record')
      .orderBy('strength_record.achieved_at', direction)
      .orderBy('strength_block.position')
      .orderBy('strength_block.id')
      .orderBy('strength_set.position')
      .orderBy('strength_set.id')
      .orderBy('strength_record.kind');
  }

  listWorkoutRecords(workoutId: string, executor: KondisExecutor = this.db) {
    return this.records(executor, 'asc').where('strength_record.workout_id', '=', workoutId).execute();
  }

  listExerciseRecords(userId: string, exerciseId: string) {
    return this.records(this.db, 'desc')
      .where('strength_record.user_id', '=', userId)
      .where('strength_record.exercise_id', '=', exerciseId)
      .execute();
  }

  /**
  The standing e1RM and heaviest record for each exercise. A tie goes to the earlier set, which got there first.
  */
  listBestRecords(userId: string) {
    return this.db
      .selectFrom('strength_record')
      .distinctOn(['exercise_id', 'kind'])
      .selectAll()
      .where('user_id', '=', userId)
      .where('kind', 'in', ['e1rm', 'heaviest'])
      .orderBy('exercise_id')
      .orderBy('kind')
      .orderBy('value', 'desc')
      .orderBy('achieved_at')
      .execute();
  }

  /**
  How much each exercise is trained lately: every finished workout with it counts, halving every 90 days, so
  a lift done often now outranks one done often years ago. Also when it was last done.
  */
  listExerciseRecency(userId: string, exerciseIds: readonly string[]) {
    if (exerciseIds.length === 0) {
      return Promise.resolve([]);
    }
    return this.db
      .selectFrom((db) =>
        db
          .selectFrom('strength_block')
          .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
          .select(['strength_block.exercise_id', 'strength_workout.id as workout_id', 'strength_workout.started_at'])
          .distinct()
          .where('strength_workout.user_id', '=', userId)
          .where('strength_workout.status', '=', 'finished')
          .where('strength_block.exercise_id', 'in', [...exerciseIds])
          .as('session'),
      )
      .select([
        'session.exercise_id',
        (eb) => eb.fn.max('session.started_at').as('last_trained_at'),
        // power() on float8 is far faster than on numeric, but fails when it underflows, so a very old session is
        // capped. The sum is numeric, which does not depend on the order of the rows: lifts always trained together tie.
        sql<number>`sum(power(0.5::float8, least(
          extract(epoch FROM now() - session.started_at)::float8 / ${90 * 86_400}::float8, 1000))::numeric)::float8`.as(
          'recency',
        ),
      ])
      .groupBy('session.exercise_id')
      .execute();
  }

  /**
  For each exercise, the record with the most reps at its heaviest weight: the heaviest record itself, or a later
  rep record at that same weight.
  */
  listTopSetRecords(userId: string) {
    return this.db
      .with('heaviest', (db) =>
        db
          .selectFrom('strength_record')
          .select(['exercise_id', (eb) => eb.fn.max('value').as('weight_kg')])
          .where('user_id', '=', userId)
          .where('kind', '=', 'heaviest')
          .groupBy('exercise_id'),
      )
      .selectFrom('strength_record')
      .innerJoin('heaviest', 'heaviest.exercise_id', 'strength_record.exercise_id')
      .distinctOn('strength_record.exercise_id')
      .selectAll('strength_record')
      .where('strength_record.user_id', '=', userId)
      .where('strength_record.kind', 'in', ['heaviest', 'reps_at_weight'])
      .where(sql<boolean>`round(strength_record.weight_kg * 1000) = round(heaviest.weight_kg * 1000)`)
      .orderBy('strength_record.exercise_id')
      .orderBy('strength_record.reps', 'desc')
      .orderBy('strength_record.achieved_at')
      .execute();
  }

  // ---------- routines

  listRoutines(userId: string) {
    return this.db
      .selectFrom('strength_routine')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('position')
      .orderBy('name')
      .execute();
  }

  getRoutine(userId: string, id: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_routine')
      .selectAll()
      .where('user_id', '=', userId)
      .where('id', '=', id)
      .executeTakeFirst();
  }

  createRoutine(values: Omit<Insertable<StrengthRoutineTable>, 'plan'> & { plan: StrengthRoutineTable['plan'] }) {
    return this.db
      .insertInto('strength_routine')
      .values({ ...values, plan: jsonb(values.plan) })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  updateRoutine(
    userId: string,
    id: string,
    values: Omit<Updateable<StrengthRoutineTable>, 'plan'> & { plan?: StrengthRoutineTable['plan'] },
  ) {
    const { plan, ...rest } = values;
    return this.db
      .updateTable('strength_routine')
      .set({ ...rest, ...(plan !== undefined && { plan: jsonb(plan) }) })
      .where('user_id', '=', userId)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
  }

  touchRoutine(executor: KondisExecutor, userId: string, id: string, at: Date) {
    return executor
      .updateTable('strength_routine')
      .set({ last_used_at: at })
      .where('user_id', '=', userId)
      .where('id', '=', id)
      .execute();
  }

  async deleteRoutine(userId: string, id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('strength_routine')
      .where('user_id', '=', userId)
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  // ---------- live

  getLiveProgress(executor: KondisExecutor, liveActivityId: string) {
    return executor
      .selectFrom('live_activity')
      .select(['status', 'progress'])
      .where('id', '=', liveActivityId)
      .executeTakeFirst();
  }

  setLiveProgress(
    executor: KondisExecutor,
    liveActivityId: string,
    values: { status: 'recording' | 'paused' | 'ended' | 'discarded'; elapsedSeconds: number; progress: unknown },
  ) {
    return executor
      .updateTable('live_activity')
      .set({
        status: values.status,
        elapsed_seconds: values.elapsedSeconds,
        progress: jsonb(values.progress),
        last_received_at: new Date(),
      })
      .where('id', '=', liveActivityId)
      .execute();
  }

  createLiveActivity(
    executor: KondisExecutor,
    values: { userId: string; workoutId: string; startedAt: Date; progress: unknown },
  ) {
    return executor
      .insertInto('live_activity')
      .values({
        user_id: values.userId,
        client_session_id: values.workoutId,
        sport: ActivityType.WeightTraining,
        started_at: values.startedAt,
        status: 'recording',
        elapsed_seconds: 0,
        distance_meters: 0,
        last_sequence: 0,
        progress: jsonb(values.progress),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
  }

  /**
  The workout's owner when the viewer may see it: the owner, or a follower neither side has blocked.
  */
  canViewWorkout(workoutId: string, viewerId: string) {
    return this.db
      .selectFrom('strength_workout')
      .select(['strength_workout.id', 'strength_workout.user_id'])
      .where('strength_workout.id', '=', workoutId)
      .where(({ or, eb, exists, selectFrom }) =>
        or([
          eb('strength_workout.user_id', '=', viewerId),
          exists(
            selectFrom('user_follow')
              .select('follower_id')
              .where('follower_id', '=', viewerId)
              .whereRef('followee_id', '=', 'strength_workout.user_id'),
          ),
        ]),
      )
      .where(
        sql<boolean>`NOT EXISTS (SELECT 1 FROM user_block b WHERE (b.blocker_id = ${viewerId}::uuid AND b.blocked_id = strength_workout.user_id) OR (b.blocker_id = strength_workout.user_id AND b.blocked_id = ${viewerId}::uuid))`,
      )
      .executeTakeFirst();
  }
}

export type ExerciseRow = Awaited<ReturnType<StrengthRepository['listExercises']>>[number];
