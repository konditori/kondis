import { Uint8ArrayReader } from '@zip.js/zip.js';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkoutWithContextDto } from 'src/dtos/strength.dto';
import { type PromiseService } from 'src/effect';
import {
  ActivityType,
  DataExportScope,
  DataExportStatus,
  JobName,
  JobStatus,
  StreamType,
  TakeoutSource,
} from 'src/enum';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { StrengthRepository } from 'src/repositories/strength.repository';
import { ActivityService } from 'src/services/activity.service';
import { ExportService } from 'src/services/export.service';
import { LiveService } from 'src/services/live-activity.service';
import { StrengthService } from 'src/services/strength.service';
import { addToBests, emptyBests, type E1rmFormula } from 'src/strength/calc';
import { readStrengthTakeout } from 'src/takeout/kondis-archive';
import { scanArchive } from 'src/takeout/scan';
import { openArchive } from 'src/takeout/strava-archive';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 17, minute)).toISOString();
const ms = (minute: number) => Date.parse(at(minute));

const exerciseId = async (db: KondisDatabase, key: string) => {
  const row = await db.selectFrom('exercise').select('id').where('key', '=', key).executeTakeFirstOrThrow();
  return row.id;
};

type WorkoutSet = WorkoutWithContextDto['workout']['blocks'][number]['sets'][number];

const setOp = (blockId: string, position: number, weightKg: number, reps: number, completedAt: string | null) => ({
  opId: crypto.randomUUID(),
  at: completedAt ?? at(0),
  type: 'set.upsert' as const,
  id: crypto.randomUUID(),
  blockId,
  position,
  kind: 'working' as const,
  weightKg,
  enteredUnit: 'kg' as const,
  reps,
  durationSeconds: null,
  distanceM: null,
  rpe: null,
  rir: null,
  failed: false,
  completedAt,
  targetWeightKg: null,
  targetReps: null,
});

// A workout as a Kondis takeout holds it: one squat set, starting `index` × 2 minutes after the first.
const takeoutWorkout = (index: number, values: Record<string, unknown> = {}) => ({
  id: `w${index}`,
  name: `Session ${index}`,
  status: 'finished',
  started_at: at(index * 2),
  ended_at: at(index * 2 + 1),
  exercises: [
    {
      position: 1,
      exercise_id: 'squat',
      exercise_key: 'barbell_back_squat',
      exercise_name: 'Squat',
      sets: [{ position: 1, kind: 'working', weight_kg: 100 + index, reps: 5, completed_at: at(index * 2) }],
    },
  ],
  ...values,
});

const takeoutSet = (position: number, kind: string, weight: number) => ({
  position,
  kind,
  weight_kg: weight,
  reps: 5,
  completed_at: at(1),
});

const foldBests = (sets: readonly { weight_kg: number | null; reps: number | null }[], formula: E1rmFormula) => {
  let bests = emptyBests();
  for (const { weight_kg: weightKg, ...set } of sets) {
    bests = addToBests(bests, { kind: 'working', failed: false, completed: true, ...set, weightKg }, formula);
  }
  return bests;
};

// Weights that differ by less than a gram count as the same, as they do when a record is looked for.
const inGrams = ({ e1rm, heaviestKg, repsByWeight }: ReturnType<typeof foldBests>) => ({
  e1rm,
  heaviest: heaviestKg === null ? null : Math.round(heaviestKg * 1000),
  repsByWeight: repsByWeight.map(({ weightKg, reps }) => [Math.round(weightKg * 1000), reps]),
});

const storedRecords = (db: KondisDatabase) =>
  db.selectFrom('strength_record').selectAll().orderBy('set_id').orderBy('kind').execute();

// The formula the bests are read from the records with, or undefined when they come from the sets.
const recordState = async (db: KondisDatabase, userId: string) => {
  const row = await db.selectFrom('strength_record_state').selectAll().where('user_id', '=', userId).executeTakeFirst();
  const workouts = await new StrengthRepository(db).hashFinishedWorkouts(db, userId);
  return row?.workouts === workouts ? row.e1rm_formula : undefined;
};

const follow = (db: KondisDatabase, followerId: string, followeeId: string) =>
  db.insertInto('user_follow').values({ follower_id: followerId, followee_id: followeeId }).execute();

const setTimezoneOffset = (db: KondisDatabase, workoutId: string, minutes: number) =>
  db.updateTable('strength_workout').set({ timezone_offset_minutes: minutes }).where('id', '=', workoutId).execute();

describe(StrengthService.name, () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let sut: PromiseService<StrengthService>;
  let live: PromiseService<LiveService>;
  let activities: PromiseService<ActivityService>;
  let factory: ReturnType<typeof createMediumFactory>;
  let eventRepository: PostgresRealtimeRepository;
  let squat: string;
  let bench: string;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    sut = testApp.get(StrengthService) as PromiseService<StrengthService>;
    live = testApp.get(LiveService) as PromiseService<LiveService>;
    activities = testApp.get(ActivityService) as PromiseService<ActivityService>;
    eventRepository = testApp.get(PostgresRealtimeRepository);
    factory = createMediumFactory(db);
    squat = await exerciseId(db, 'barbell_back_squat');
    bench = await exerciseId(db, 'barbell_bench_press');
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    vi.restoreAllMocks();
    vi.spyOn(eventRepository, 'emit').mockResolvedValue();
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  /**
  Starts a workout with one squat block and the given sets, all checked off.
  */
  const lift = async (
    userId: string,
    minute: number,
    sets: [weightKg: number, reps: number][],
    finish = true,
    exercise = squat,
  ) => {
    const id = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    await sut.start(userId, { id, startedAt: at(minute), timezoneOffsetMinutes: 60, name: 'Legs' });
    await sut.applyOps(userId, id, [
      {
        opId: crypto.randomUUID(),
        at: at(minute),
        type: 'block.upsert',
        id: blockId,
        exerciseId: exercise,
        position: 1,
        supersetKey: null,
        restSeconds: null,
        note: null,
      },
      ...sets.map(([weightKg, reps], index) => setOp(blockId, index + 1, weightKg, reps, at(minute + index + 1))),
    ]);
    if (finish) {
      await sut.finish(userId, id, { endedAt: at(minute + 30) });
    }
    return { id, blockId };
  };

  /**
  Finishes one workout with a set of each lift.
  */
  const train = async (userId: string, minute: number, sets: [exercise: string, weightKg: number, reps: number][]) => {
    const id = crypto.randomUUID();
    await sut.start(userId, { id, startedAt: at(minute), timezoneOffsetMinutes: 60, name: 'Full body' });
    await sut.applyOps(
      userId,
      id,
      sets.flatMap(([exercise, weightKg, reps], index) => {
        const blockId = crypto.randomUUID();
        return [
          {
            opId: crypto.randomUUID(),
            at: at(minute),
            type: 'block.upsert' as const,
            id: blockId,
            exerciseId: exercise,
            position: index + 1,
            supersetKey: null,
            restSeconds: null,
            note: null,
          },
          setOp(blockId, 1, weightKg, reps, at(minute + index + 1)),
        ];
      }),
    );
    await sut.finish(userId, id, { endedAt: at(minute + 30) });
  };

  const spyOnQueries = () => {
    const strength = testApp.get(StrengthRepository);
    return {
      records: vi.spyOn(strength, 'listBestRecords'),
      exercises: vi.spyOn(strength, 'getExercises'),
      recency: vi.spyOn(strength, 'listExerciseRecency'),
    };
  };

  const search = (userId: string) => sut.handleRecordsRecompute({ userId });

  const remove = async (userId: string, workoutId: string) => {
    const { workout } = await sut.get(userId, workoutId);
    await activities.handleActivityDelete({ id: workout.activityId! });
  };

  const recordsOf = async (workoutId: string) => {
    const rows = await db
      .selectFrom('strength_record')
      .select(['kind', 'value', 'previous_value'])
      .where('workout_id', '=', workoutId)
      .orderBy('kind')
      .execute();
    return rows.map(({ kind, value, previous_value }) => [kind, value, previous_value]);
  };

  /**
  Compares the bests of every lift with those from every set, with each workout left out in turn, or only one.
  */
  const expectBestsOfEverySet = async (userId: string, only?: string) => {
    const repository = new StrengthRepository(db);
    const ids = [squat, bench];
    const workouts = await db.selectFrom('strength_workout').select('id').where('user_id', '=', userId).execute();
    for (const leftOut of [undefined, ...(only ? [only] : workouts.map(({ id }) => id))]) {
      const all = await repository.listHistorySets(userId, ids, leftOut);
      for (const formula of ['epley', 'brzycki'] as const) {
        const deciding = await repository.listBestSets(userId, ids, formula, leftOut);
        for (const id of ids) {
          const of = <T extends { exercise_id: string }>(sets: T[]) => sets.filter((set) => set.exercise_id === id);
          expect(inGrams(foldBests(of(deciding), formula)), `${formula} without ${leftOut}`).toEqual(
            inGrams(foldBests(of(all), formula)),
          );
        }
      }
    }
  };

  /**
  Does what `work` does as the previous server would, which writes workouts and records but not the state of them.
  */
  const asPreviousServer = async <T>(userId: string, work: () => Promise<T>): Promise<T> => {
    const state = () => db.selectFrom('strength_record_state').selectAll().where('user_id', '=', userId);
    const before = await state().executeTakeFirst();
    try {
      return await work();
    } finally {
      await db.deleteFrom('strength_record_state').where('user_id', '=', userId).execute();
      if (before) {
        await db.insertInto('strength_record_state').values(before).execute();
      }
    }
  };

  const bestsOf = async (userId: string) => {
    const { bests } = await sut.getExerciseContext(userId, squat);
    return { e1rm: bests.e1rm, heaviestKg: bests.heaviestKg };
  };

  it('starts one workout at a time, and a retried start returns the same one', async () => {
    const user = await factory.newUser();
    const id = crypto.randomUUID();

    const first = await sut.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60 });
    const retried = await sut.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60 });

    expect(first.workout).toMatchObject({ id, status: 'active', name: 'Tuesday Evening' });
    expect(retried.workout.id).toBe(id);
    await expect(
      sut.start(user.id, { id: crypto.randomUUID(), startedAt: at(1), timezoneOffsetMinutes: 60 }),
    ).rejects.toMatchObject({
      details: { activeWorkoutId: id },
    });
    await expect(sut.getActive(user.id)).resolves.toMatchObject({ active: { workout: { id } } });
  });

  it('names a workout after its weekday and lifts until the lifter names it', async () => {
    const user = await factory.newUser();
    const id = crypto.randomUUID();
    const block = (blockId: string, exercise: string, position: number) => ({
      opId: crypto.randomUUID(),
      at: at(1),
      type: 'block.upsert' as const,
      id: blockId,
      exerciseId: exercise,
      position,
      supersetKey: null,
      restSeconds: null,
      note: null,
    });
    const squatBlock = crypto.randomUUID();
    const benchBlock = crypto.randomUUID();
    await sut.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60 });

    await sut.applyOps(user.id, id, [block(squatBlock, squat, 1), block(benchBlock, bench, 2)]);
    const planned = await sut.get(user.id, id);
    expect(planned.workout.name).toBe('Tuesday Evening: Squat, Bench press');

    // The bench sets are never checked off, so the bench press leaves the name with them.
    await sut.applyOps(user.id, id, [setOp(squatBlock, 1, 100, 5, at(2)), setOp(benchBlock, 1, 80, 5, null)]);
    const finished = await sut.finish(user.id, id, { endedAt: at(30), name: 'Tuesday Evening: Squat, Bench press' });
    expect(finished.workout.name).toBe('Tuesday Evening: Squat');

    const named = crypto.randomUUID();
    const namedBlock = crypto.randomUUID();
    await sut.start(user.id, { id: named, startedAt: at(60), timezoneOffsetMinutes: 60 });
    await sut.applyOps(user.id, named, [
      { opId: crypto.randomUUID(), at: at(61), type: 'workout.update', name: 'Leg day' },
      block(namedBlock, squat, 1),
      setOp(namedBlock, 1, 100, 5, at(62)),
    ]);
    const kept = await sut.finish(user.id, named, { endedAt: at(90) });
    expect(kept.workout.name).toBe('Leg day');
  });

  it('applies each op once and lets the newest client edit win', async () => {
    const user = await factory.newUser();
    const { id, blockId } = await lift(user.id, 0, [], false);
    const set = setOp(blockId, 1, 100, 5, null);

    const firstBatch = await sut.applyOps(user.id, id, [set]);
    const retried = await sut.applyOps(user.id, id, [set]);
    await sut.applyOps(user.id, id, [{ ...set, opId: crypto.randomUUID(), at: at(5), weightKg: 105 }]);
    await sut.applyOps(user.id, id, [{ ...set, opId: crypto.randomUUID(), at: at(3), weightKg: 90 }]);

    expect(firstBatch.applied).toEqual([set.opId]);
    expect(retried.applied).toEqual([]);
    expect(retried.revision).toBe(firstBatch.revision);
    const { workout } = await sut.get(user.id, id);
    expect(workout.blocks[0]!.sets).toEqual([expect.objectContaining({ id: set.id, weightKg: 105 })]);
  });

  it('ignores sets aimed at another workout', async () => {
    const owner = await factory.newUser();
    const intruder = await factory.newUser();
    const target = await lift(owner.id, 0, [], false);
    const own = await lift(intruder.id, 0, [], false);

    await sut.applyOps(intruder.id, own.id, [setOp(target.blockId, 1, 300, 1, at(1))]);

    const { workout } = await sut.get(owner.id, target.id);
    expect(workout.blocks[0]!.sets).toEqual([]);
    await expect(sut.applyOps(intruder.id, target.id, [setOp(target.blockId, 1, 300, 1, at(1))])).rejects.toThrow(
      'Workout not found',
    );
  });

  it('finishes into an activity with a summary and the records it set', async () => {
    const user = await factory.newUser();
    await lift(user.id, 0, [
      [100, 5],
      [100, 5],
    ]);
    const { id } = await lift(
      user.id,
      60,
      [
        [102.5, 5],
        [100, 6],
      ],
      false,
    );

    const during = await sut.get(user.id, id);
    expect(during.workout.records.map((record) => record.kind)).toEqual(['e1rm', 'heaviest', 'e1rm', 'reps_at_weight']);

    const finished = await sut.finish(user.id, id, { endedAt: at(90), feeling: 4 });

    expect(finished.workout).toMatchObject({
      status: 'finished',
      feeling: 4,
      summary: { durationSeconds: 1800, setCount: 2, workingSets: 2, reps: 11, volumeKg: 1112.5, recordCount: 4 },
    });
    expect(finished.workout.records).toHaveLength(4);
    const activity = await db
      .selectFrom('activity')
      .innerJoin('activity_metric', 'activity_metric.activity_id', 'activity.id')
      .select(['activity.sport', 'activity.name', 'activity_metric.moving_time'])
      .where('activity.id', '=', finished.workout.activityId!)
      .executeTakeFirstOrThrow();
    expect(activity).toEqual({ sport: 'weight_training', name: 'Legs', moving_time: 1800 });
    const history = await sut.listWorkouts(user.id, undefined, 1);
    expect(history.workouts[0]!.id).toBe(id);
    expect(history.nextCursor).not.toBeNull();
    const older = await sut.listWorkouts(user.id, history.nextCursor!, 1);
    expect(older.workouts).toHaveLength(1);
    expect(older.workouts[0]!.id).not.toBe(id);
  });

  it('keeps where the workout is done and gives the place to its activity', async () => {
    const user = await factory.newUser();
    const { id, blockId } = await lift(user.id, 0, [[100, 5]], false);
    const locate = (location: { latitude: number; longitude: number } | null, minute: number) => ({
      opId: crypto.randomUUID(),
      at: at(minute),
      type: 'workout.update' as const,
      location,
    });

    await expect(sut.get(user.id, id)).resolves.toMatchObject({ workout: { location: null } });
    await sut.applyOps(user.id, id, [locate({ latitude: 59.3293, longitude: 18.0686 }, 1)]);
    await expect(sut.get(user.id, id)).resolves.toMatchObject({
      workout: { location: { latitude: 59.3293, longitude: 18.0686 } },
    });
    await sut.applyOps(user.id, id, [{ ...setOp(blockId, 2, 100, 5, at(2)) }]);
    // An update without a location leaves it be.
    await sut.applyOps(user.id, id, [{ opId: crypto.randomUUID(), at: at(3), type: 'workout.update', notes: 'Good' }]);

    const finished = await sut.finish(user.id, id, { endedAt: at(30) });

    expect(finished.workout.location).toEqual({ latitude: 59.3293, longitude: 18.0686 });
    await expect(activities.getById(finished.workout.activityId!, user.id)).resolves.toMatchObject({
      location: { latitude: 59.3293, longitude: 18.0686 },
    });

    const edit = (ops: ReturnType<typeof locate>[], revision: number) =>
      sut.editFinished(user.id, id, { revision, name: 'Legs', notes: 'Good', ops });
    const moved = await edit([locate({ latitude: 57.7089, longitude: 11.9746 }, 40)], finished.workout.revision);
    expect(moved.workout.location).toEqual({ latitude: 57.7089, longitude: 11.9746 });
    await expect(activities.getById(finished.workout.activityId!, user.id)).resolves.toMatchObject({
      location: { latitude: 57.7089, longitude: 11.9746 },
    });
    const cleared = await edit([locate(null, 41)], moved.workout.revision);
    expect(cleared.workout.location).toBeNull();
    await expect(activities.getById(finished.workout.activityId!, user.id)).resolves.toMatchObject({ location: null });
    await expect(
      sut.editFinished(user.id, id, {
        revision: cleared.workout.revision,
        name: 'Legs',
        notes: null,
        ops: [{ ...locate(null, 42), notes: 'Changed' }],
      }),
    ).rejects.toThrow('only have its location changed');
  });

  it('drops sets that were never checked off when finishing', async () => {
    const user = await factory.newUser();
    const { id, blockId } = await lift(user.id, 0, [[60, 8]], false);
    await sut.applyOps(user.id, id, [setOp(blockId, 2, 60, 8, null)]);

    const finished = await sut.finish(user.id, id, { endedAt: at(30) });

    expect(finished.workout.blocks[0]!.sets).toHaveLength(1);
  });

  it('imports StrengthLog rows once and gives records to the lifts that beat earlier sessions', async () => {
    const user = await factory.newUser();
    const csv = [
      'workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form',
      `"Later, heavy",${ms(60)},${ms(80)},Squat,,110,5,false,false,${ms(70)},"A ""hard"" set",Top work,8`,
      `Baseline,${ms(0)},${ms(30)},Squat,,100,5,false,false,${ms(20)},,,`,
      `Baseline,${ms(0)},${ms(30)},Squat,,40,10,true,false,${ms(10)},,,`,
      `Baseline,${ms(0)},${ms(30)},Seated Axle Press,,50,5,false,false,${ms(25)},,,`,
    ].join('\r\n');

    const importId = crypto.randomUUID();
    await db.insertInto('strength_import').values({ id: importId, user_id: user.id, total: 2 }).execute();

    await expect(sut.handleStrengthLogImport({ userId: user.id, importId, csv })).resolves.toBe(JobStatus.Success);
    await expect(sut.getStrengthLogImport(user.id, importId)).resolves.toEqual({
      importId,
      status: 'completed',
      total: 2,
      processed: 2,
      duplicates: 0,
    });
    await expect(sut.handleStrengthLogImport({ userId: user.id, importId, csv })).resolves.toBe(JobStatus.Skipped);
    await expect(sut.getStrengthLogImport(user.id, importId)).resolves.toMatchObject({
      status: 'completed',
      processed: 2,
      duplicates: 2,
    });
    const stranger = await factory.newUser();
    await expect(sut.getStrengthLogImport(stranger.id, importId)).rejects.toThrow('Import not found');
    const { workouts } = await sut.listWorkouts(user.id, undefined, 10);
    expect(workouts).toHaveLength(2);
    expect(workouts[0]).toMatchObject({ name: 'Later, heavy', summary: { workingSets: 1, recordCount: 2 } });
    const later = await sut.get(user.id, workouts[0]!.id);
    expect(later.workout).toMatchObject({
      feeling: 4,
      notes: 'Top work',
      blocks: [{ exerciseId: squat, sets: [{ note: 'A "hard" set' }] }],
    });
    const earlier = await sut.get(user.id, workouts[1]!.id);
    expect(earlier.workout.blocks[0]!.sets.map(({ kind }) => kind)).toEqual(['warmup', 'working']);
    expect(earlier.context.exercises).toContainEqual(
      expect.objectContaining({ name: 'Seated Axle Press', custom: true }),
    );
    await expect(live.list(user.id)).resolves.toEqual([]);
    expect(eventRepository.emit).not.toHaveBeenCalled();
  });

  it('imports a StrengthLog workout with more sets than one insert takes, with its activity and metrics', async () => {
    const user = await factory.newUser();
    const header =
      'workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form';
    const sets = Array.from(
      { length: 1200 },
      (_, index) => `Marathon,${ms(0)},${ms(50)},Squat,,${60 + (index % 40)},5,false,false,${ms(1) + index * 1000},,,`,
    );
    const importId = crypto.randomUUID();
    await db.insertInto('strength_import').values({ id: importId, user_id: user.id, total: 1 }).execute();

    await expect(
      sut.handleStrengthLogImport({ userId: user.id, importId, csv: [header, ...sets].join('\n') }),
    ).resolves.toBe(JobStatus.Success);

    await expect(sut.getStrengthLogImport(user.id, importId)).resolves.toMatchObject({
      status: 'completed',
      processed: 1,
      duplicates: 0,
    });
    const { workouts } = await sut.listWorkouts(user.id, undefined, 10);
    expect(workouts).toHaveLength(1);
    expect(workouts[0]!.summary).toMatchObject({ workingSets: 1200 });
    const { workout } = await sut.get(user.id, workouts[0]!.id);
    expect(workout.blocks).toHaveLength(1);
    expect(workout.blocks[0]!.sets.map(({ position }) => position)).toEqual(
      Array.from({ length: 1200 }, (_, index) => index + 1),
    );
    const activity = await db
      .selectFrom('activity')
      .innerJoin('activity_metric', 'activity_metric.activity_id', 'activity.id')
      .select(['activity.metrics_computed_at', 'activity_metric.elapsed_time'])
      .where('activity.id', '=', workout.activityId!)
      .executeTakeFirstOrThrow();
    expect(activity.metrics_computed_at).not.toBeNull();
    expect(activity.elapsed_time).toBe(50 * 60);
  });

  it.each(['2026-12-16T18:00:00.000Z', '2026-12-16T18:00:00.000Z_not-a-uuid', `never_${crypto.randomUUID()}`])(
    'rejects the malformed workout cursor %j',
    async (cursor) => {
      const user = await factory.newUser();
      await expect(sut.listWorkouts(user.id, cursor, 10)).rejects.toThrow('Invalid cursor');
    },
  );

  it('changes nothing when a preference update names no preference', async () => {
    const user = await factory.newUser();
    await sut.updatePreferences(user.id, { defaultRestSeconds: 150 });
    await sut.updateExercisePreference(user.id, squat, { stickyNote: 'Elbows in' });

    await expect(sut.updatePreferences(user.id, {})).resolves.toMatchObject({ defaultRestSeconds: 150 });
    await expect(sut.updateExercisePreference(user.id, squat, {})).resolves.toMatchObject({
      preference: { stickyNote: 'Elbows in' },
    });
  });

  it('leaves out only the workouts of a takeout that the database refuses, and a repeated start', async () => {
    const storage = testApp.get(FileSystemStorageRepository);
    const user = await factory.newUser();
    // 30 workouts take two batches. The first batch holds one the database refuses (a bodyweight must be
    // positive) and one that starts when another does.
    const workouts = [
      ...Array.from({ length: 30 }, (_, index) => takeoutWorkout(index, index === 7 ? { bodyweight_kg: -1 } : {})),
      takeoutWorkout(3, { id: 'again', name: 'Same start' }),
    ];
    const storagePath = storage.buildTemporaryPath('.json');
    await storage.write(
      storagePath,
      Buffer.from(
        JSON.stringify({
          workouts: workouts.map((value) => JSON.stringify(value)).join('\n'),
          exercises: null,
          routines: null,
          preferences: null,
        }),
      ),
    );

    await expect(sut.handleStrengthTakeoutImport({ userId: user.id, storagePath })).resolves.toBe(JobStatus.Success);

    const { workouts: listed } = await sut.listWorkouts(user.id, undefined, 50);
    expect(listed).toHaveLength(29);
    expect(listed.map(({ name }) => name)).not.toContain('Session 7');
    expect(listed.map(({ name }) => name)).not.toContain('Same start');
    // Nothing of the refused workout is left behind.
    const counts = await db
      .selectFrom('activity')
      .select((eb) => eb.fn.countAll<number>().as('activities'))
      .where('user_id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(Number(counts.activities)).toBe(29);
  });

  it('tries a takeout again when the database or its file could not be reached', async () => {
    const storage = testApp.get(FileSystemStorageRepository);
    const user = await factory.newUser();
    const storagePath = storage.buildTemporaryPath('.json');
    const workouts = [takeoutWorkout(0), takeoutWorkout(1)].map((value) => JSON.stringify(value)).join('\n');
    await storage.write(
      storagePath,
      Buffer.from(JSON.stringify({ workouts, exercises: null, routines: null, preferences: null })),
    );
    const run = () => sut.handleStrengthTakeoutImport({ userId: user.id, storagePath });

    const read = vi.spyOn(storage, 'read');
    read.mockRejectedValueOnce(Object.assign(new Error('too many open files'), { code: 'EMFILE' }));
    await expect(run()).rejects.toThrow('too many open files');
    const insert = vi.spyOn(StrengthRepository.prototype, 'insertWorkouts');
    insert.mockRejectedValue(Object.assign(new Error('the database is shutting down'), { code: '57P01' }));
    await expect(run()).rejects.toThrow('the database is shutting down');
    insert.mockRestore();

    await expect(run()).resolves.toBe(JobStatus.Success);
    await expect(sut.listWorkouts(user.id, undefined, 10)).resolves.toMatchObject({ workouts: [{}, {}] });
    // The file is deleted with the import, so another run finds nothing to do.
    await expect(run()).resolves.toBe(JobStatus.Skipped);
    read.mockRestore();
  });

  it('finds the records of an import that stopped after its workouts landed when it is tried again', async () => {
    const storage = testApp.get(FileSystemStorageRepository);
    const workouts = [takeoutWorkout(0), takeoutWorkout(1)];
    const storagePath = storage.buildTemporaryPath('.json');
    await storage.write(
      storagePath,
      Buffer.from(
        JSON.stringify({
          workouts: workouts.map((value) => JSON.stringify(value)).join('\n'),
          exercises: null,
          routines: null,
          preferences: null,
        }),
      ),
    );
    const csv = [
      'workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form',
      `Later,${ms(60)},${ms(80)},Squat,,110,5,false,false,${ms(70)},,,`,
      `Baseline,${ms(0)},${ms(30)},Squat,,100,5,false,false,${ms(20)},,,`,
    ].join('\r\n');
    const imports = [
      (userId: string) => sut.handleStrengthTakeoutImport({ userId, storagePath }),
      (userId: string) => sut.handleStrengthLogImport({ userId, csv }),
    ];

    for (const run of imports) {
      const user = await factory.newUser();
      const search = vi.spyOn(StrengthRepository.prototype, 'listFinishedLifts');
      search.mockRejectedValueOnce(new Error('connection lost'));
      await expect(run(user.id)).rejects.toThrow('connection lost');
      search.mockRestore();
      await expect(recordState(db, user.id)).resolves.toBeUndefined();

      await run(user.id);

      const { workouts: listed } = await sut.listWorkouts(user.id, undefined, 10);
      expect(listed).toHaveLength(2);
      expect(listed[0]!.summary).toMatchObject({ recordCount: 2 });
      await expect(recordState(db, user.id)).resolves.toBe('epley');
    }
  });

  it('imports a workout with a warm-up and an exercise added between others', async () => {
    const storage = testApp.get(FileSystemStorageRepository);
    const user = await factory.newUser();
    const [exercise] = takeoutWorkout(0).exercises;
    const workout = takeoutWorkout(0, {
      exercises: [
        {
          ...exercise,
          position: 1,
          sets: [takeoutSet(1, 'working', 100), takeoutSet(0.5, 'warmup', 60), takeoutSet(2, 'working', 105)],
        },
        { ...exercise, position: 2, sets: [takeoutSet(3, 'working', 80)] },
        { ...exercise, position: 1.5, sets: [takeoutSet(1, 'working', 90)] },
      ],
    });
    const storagePath = storage.buildTemporaryPath('.json');
    await storage.write(
      storagePath,
      Buffer.from(
        JSON.stringify({ workouts: JSON.stringify(workout), exercises: null, routines: null, preferences: null }),
      ),
    );

    await expect(sut.handleStrengthTakeoutImport({ userId: user.id, storagePath })).resolves.toBe(JobStatus.Success);

    const { workouts } = await sut.listWorkouts(user.id, undefined, 10);
    expect(workouts).toHaveLength(1);
    const imported = await sut.get(user.id, workouts[0].id);
    expect(imported.workout.blocks.map((block) => block.sets.map(({ weightKg }) => weightKg))).toEqual([
      [60, 100, 105],
      [90],
      [80],
    ]);
  });

  it('lets only the transaction that writes an imported workout commit without waiting for the disk', async () => {
    const user = await factory.newUser();
    const strength = new StrengthRepository(db);
    const setting = await db.transaction().execute(async (trx) => {
      await strength.lockHistoryForImport(trx, user.id);
      const { rows } = await sql<{ synchronous_commit: string }>`SHOW synchronous_commit`.execute(trx);
      return rows[0]!;
    });
    expect(setting.synchronous_commit).toBe('off');
    const after = await sql<{ synchronous_commit: string }>`SHOW synchronous_commit`.execute(db);
    expect(after.rows[0]!.synchronous_commit).toBe('on');
  });

  it('imports the strength training of a Kondis takeout into another account, once', async () => {
    const exports = testApp.get(ExportService);
    const storage = testApp.get(FileSystemStorageRepository);
    const lifter = await factory.newUser();
    const custom = await sut.createExercise(lifter.id, {
      name: 'Garage press',
      equipment: 'barbell',
      measure: 'weight_reps',
      category: 'chest',
      unilateral: false,
    });
    await sut.createRoutine(lifter.id, {
      name: 'Push day',
      notes: 'Go',
      position: 0,
      plan: {
        blocks: [
          {
            exerciseId: custom.id,
            supersetKey: null,
            restSeconds: 120,
            note: null,
            sets: [{ kind: 'working', targetReps: 5, targetWeightKg: 50, targetRpe: 8 }],
          },
          // A built-in exercise that was planned but never done.
          {
            exerciseId: bench,
            supersetKey: null,
            restSeconds: 90,
            note: null,
            sets: [{ kind: 'working', targetReps: 10, targetWeightKg: null, targetRpe: null }],
          },
        ],
      },
    });
    await sut.updatePreferences(lifter.id, { defaultRestSeconds: 150, e1rmFormula: 'brzycki' });
    await sut.updateExercisePreference(lifter.id, custom.id, { stickyNote: 'Elbows in' });
    await lift(lifter.id, 0, [
      [100, 5],
      [105, 3],
    ]);
    await lift(lifter.id, 60, [[50, 8]], true, custom.id);
    // A workout still in progress is left out.
    await lift(lifter.id, 120, [[60, 5]], false);

    // The lifter's takeout, built by the test app's job queue.
    const created = await exports.create(lifter, { scope: DataExportScope.User });
    await vi.waitFor(
      async () => {
        const current = await exports.get(lifter, created.id);
        expect(current.status).toBe(DataExportStatus.Ready);
      },
      { timeout: 30_000, interval: 100 },
    );
    const { file } = await exports.openPart(lifter, created.id, 1);
    const bytes = new Uint8Array(await new Response(file.stream() as ReadableStream).arrayBuffer());
    const zip = openArchive(new Uint8ArrayReader(bytes));
    const scanned = await scanArchive(zip, TakeoutSource.Kondis);
    const staged = await readStrengthTakeout(scanned.strength!);
    await zip.close();
    // Workout activities come back through the strength import, not as activities of their own.
    expect(scanned.items).toEqual([]);

    const importer = await factory.newUser();
    const runImport = async () => {
      const storagePath = storage.buildTemporaryPath('.json');
      await storage.write(storagePath, Buffer.from(JSON.stringify(staged)));
      const result = await sut.handleStrengthTakeoutImport({ userId: importer.id, storagePath });
      await expect(storage.read(storagePath)).rejects.toThrow();
      return result;
    };
    await expect(runImport()).resolves.toBe(JobStatus.Success);

    const imported = await sut.listExercises(importer.id);
    const garage = imported.find((exercise) => exercise.name === 'Garage press');
    expect(garage).toMatchObject({ custom: true, preference: expect.objectContaining({ stickyNote: 'Elbows in' }) });
    expect(garage!.id).not.toBe(custom.id);
    await expect(sut.getPreferences(importer.id)).resolves.toMatchObject({
      defaultRestSeconds: 150,
      e1rmFormula: 'brzycki',
    });
    await expect(sut.listRoutines(importer.id)).resolves.toEqual([
      expect.objectContaining({
        name: 'Push day',
        notes: 'Go',
        plan: {
          blocks: [
            expect.objectContaining({ exerciseId: garage!.id, restSeconds: 120 }),
            expect.objectContaining({ exerciseId: bench, restSeconds: 90 }),
          ],
        },
      }),
    ]);

    // A workout as the lifter sees it, with exercises by name: the importer's custom exercise has an id of its own.
    const shape = async (userId: string) => {
      const exercises = await sut.listExercises(userId);
      const byName = (value: unknown): unknown => {
        let json = JSON.stringify(value);
        for (const exercise of exercises) {
          json = json.split(exercise.id).join(exercise.name);
        }
        return JSON.parse(json);
      };
      const { workouts } = await sut.listWorkouts(userId, undefined, 10);
      return Promise.all(
        workouts.map(async ({ id }) => {
          const { workout } = await sut.get(userId, id);
          expect(workout.activityId).not.toBeNull();
          return {
            name: workout.name,
            status: workout.status,
            startedAt: workout.startedAt,
            endedAt: workout.endedAt,
            timezoneOffsetMinutes: workout.timezoneOffsetMinutes,
            summary: byName(workout.summary),
            records: workout.records.map(({ kind }) => kind).toSorted(),
            blocks: workout.blocks.map((block) => ({
              exercise: byName(block.exerciseId),
              sets: block.sets.map(({ kind, weightKg, reps, completedAt }) => ({ kind, weightKg, reps, completedAt })),
            })),
          };
        }),
      );
    };
    const original = await shape(lifter.id);
    const copy = await shape(importer.id);
    expect(copy).toHaveLength(2);
    expect(copy).toEqual(original.filter((workout) => workout.status === 'finished'));

    // A second import of the same takeout adds nothing.
    await expect(runImport()).resolves.toBe(JobStatus.Skipped);
    await expect(sut.listWorkouts(importer.id, undefined, 10)).resolves.toMatchObject({
      workouts: [expect.anything(), expect.anything()],
    });
    await expect(sut.listRoutines(importer.id)).resolves.toHaveLength(1);
    const again = await sut.listExercises(importer.id);
    expect(again.filter((exercise) => exercise.custom)).toHaveLength(1);
  });

  it('lists each lift with its best estimated max and heaviest set, and only for the lifter', async () => {
    const user = await factory.newUser();
    const stranger = await factory.newUser();
    await lift(user.id, 0, [[100, 5]]);
    const heavy = await lift(user.id, 60, [[110, 1]]);
    const volume = await lift(user.id, 120, [[95, 10]]);
    await lift(stranger.id, 0, [[200, 5]]);

    const bests = await sut.listBests(user.id);

    expect(bests).toEqual([
      {
        exercise: expect.objectContaining({ id: squat, useCount: 3 }),
        e1rm: { value: 126.67, weightKg: 95, reps: 10, workoutId: volume.id, achievedAt: at(121) },
        heaviest: { value: 110, weightKg: 110, reps: 1, workoutId: heavy.id, achievedAt: at(61) },
        lastTrainedAt: at(120),
      },
    ]);
    const newcomer = await factory.newUser();
    await expect(sut.listBests(newcomer.id)).resolves.toEqual([]);
  });

  it('shows the most reps done at the heaviest weight, from the set that first did them', async () => {
    const user = await factory.newUser();
    await lift(user.id, 0, [[110, 1]]);
    const triple = await lift(user.id, 60, [[110, 3]]);
    await lift(user.id, 120, [[110, 3]]);

    const [squatBests] = await sut.listBests(user.id);

    expect(squatBests?.heaviest).toEqual({
      value: 110,
      weightKg: 110,
      reps: 3,
      workoutId: triple.id,
      achievedAt: at(61),
    });
  });

  it('puts the records a workout beat on its activity, but not the first time a lift is done', async () => {
    const user = await factory.newUser();
    const first = await lift(user.id, 0, [[100, 5]]);
    const better = await lift(user.id, 60, [
      [100, 6],
      [105, 3],
    ]);

    const { activities: feed } = await activities.listRecent({ limit: 10 }, user.id);
    const records = (workoutId: string) =>
      feed.find((activity) => activity.strength?.workoutId === workoutId)?.strength?.records;

    expect(records(first.id)).toEqual([]);
    expect(records(better.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          exerciseId: squat,
          kind: 'reps_at_weight',
          value: 6,
          previousValue: 5,
          weightKg: 100,
        }),
        expect.objectContaining({ exerciseId: squat, kind: 'heaviest', value: 105, previousValue: 100, reps: 3 }),
      ]),
    );
  });

  it('lists each lift with its sets on the activity and ranks its heaviest set within the year', async () => {
    const user = await factory.newUser();
    const nextYear = 60 * 24 * 40;
    const light = await lift(user.id, 0, [
      [60, 5],
      [80, 5],
    ]);
    const heavy = await lift(user.id, 60, [[100, 3]]);
    const middle = await lift(user.id, 120, [[90, 5]]);
    const fourth = await lift(user.id, 180, [[70, 5]]);
    const january = await lift(user.id, nextYear, [[50, 5]]);

    const { activities: feed } = await activities.listRecent({ limit: 10 }, user.id);
    const strength = (workoutId: string) =>
      feed.find((activity) => activity.strength?.workoutId === workoutId)?.strength;

    expect(strength(light.id)).toMatchObject({
      year: 2026,
      exercises: [
        {
          exerciseId: squat,
          equipment: 'barbell',
          barKg: 20,
          sets: [
            { weightKg: 60, reps: 5 },
            { weightKg: 80, reps: 5 },
          ],
          yearRank: 3,
        },
      ],
    });
    expect(strength(heavy.id)?.exercises[0]?.yearRank).toBe(1);
    expect(strength(middle.id)?.exercises[0]?.yearRank).toBe(2);
    expect(strength(fourth.id)?.exercises[0]?.yearRank).toBeNull();
    // Alone in its year, so it beat nothing.
    expect(strength(january.id)).toMatchObject({ year: 2027, exercises: [{ yearRank: null }] });
  });

  it('ranks equal lifts by reps, then the earlier workout, apart for each lifter and lift', async () => {
    const user = await factory.newUser();
    const friend = await factory.newUser();
    await follow(db, user.id, friend.id);
    const early = await lift(user.id, 0, [[100, 5]]);
    const late = await lift(user.id, 60, [[100, 5]]);
    const reps = await lift(user.id, 120, [
      [100, 6],
      [90, 10],
    ]);
    const press = await lift(user.id, 180, [[100, 8]], true, bench);
    const theirs = await lift(friend.id, 0, [[200, 5]]);
    const theirsLighter = await lift(friend.id, 60, [[190, 5]]);

    const { activities: feed } = await activities.feed(user.id, { limit: 10 });
    const rank = (workout: { id: string }) =>
      feed.find((activity) => activity.strength?.workoutId === workout.id)?.strength?.exercises[0]?.yearRank;

    expect([reps, early, late].map((workout) => rank(workout))).toEqual([1, 2, 3]);
    expect(rank(press)).toBeNull();
    expect([theirs, theirsLighter].map((workout) => rank(workout))).toEqual([1, 2]);
  });

  it('ranks a workout in the year it was where it was done', async () => {
    const user = await factory.newUser();
    // 22:30 UTC on 31 December: still 2026 in UTC, already 2027 two hours east.
    const newYear = 60 * 24 * 30 + 330;
    const before = await lift(user.id, 0, [[100, 5]]);
    const eve = await lift(user.id, newYear, [[110, 5]]);
    const after = await lift(user.id, newYear + 60 * 24, [[90, 5]]);
    const strength = async (workoutId: string) => {
      const { activities: listed } = await activities.listRecent({ limit: 10 }, user.id);
      const activity = listed.find((candidate) => candidate.strength?.workoutId === workoutId);
      // A single activity is ranked among the same workouts as a page of them.
      const detail = await activities.getById(activity!.id, user.id);
      expect(detail?.strength).toEqual(activity?.strength);
      return { year: activity?.strength?.year, rank: activity?.strength?.exercises[0]?.yearRank };
    };

    await setTimezoneOffset(db, eve.id, 0);
    await expect(strength(eve.id)).resolves.toEqual({ year: 2026, rank: 1 });
    await expect(strength(before.id)).resolves.toEqual({ year: 2026, rank: 2 });
    await expect(strength(after.id)).resolves.toEqual({ year: 2027, rank: null });

    await setTimezoneOffset(db, eve.id, 120);
    await expect(strength(eve.id)).resolves.toEqual({ year: 2027, rank: 1 });
    await expect(strength(before.id)).resolves.toEqual({ year: 2026, rank: null });
    await expect(strength(after.id)).resolves.toEqual({ year: 2027, rank: 2 });
  });

  it('lists a lift that was only warmed up or failed with every set done, unranked', async () => {
    const user = await factory.newUser();
    const id = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    await sut.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60, name: 'Legs' });
    await sut.applyOps(user.id, id, [
      {
        opId: crypto.randomUUID(),
        at: at(0),
        type: 'block.upsert',
        id: blockId,
        exerciseId: squat,
        position: 1,
        supersetKey: null,
        restSeconds: null,
        note: null,
      },
      { ...setOp(blockId, 1, 60, 5, at(1)), kind: 'warmup' as const },
      { ...setOp(blockId, 2, 100, 2, at(2)), failed: true },
    ]);
    await sut.finish(user.id, id, { endedAt: at(30) });

    const { activities: feed } = await activities.listRecent({ limit: 10 }, user.id);
    expect(feed.find((activity) => activity.strength?.workoutId === id)?.strength).toMatchObject({
      exercises: [
        {
          exerciseId: squat,
          sets: [
            { weightKg: 60, reps: 5 },
            { weightKg: 100, reps: 2 },
          ],
          yearRank: null,
        },
      ],
    });
  });

  it('describes an exercise with its heaviest set, rep maxes and the records each session beat', async () => {
    const user = await factory.newUser();
    await lift(user.id, 0, [[100, 5]]);
    const heavy = await lift(user.id, 60, [
      [110, 1],
      [90, 5],
    ]);

    const detail = await sut.getExerciseDetail(user.id, squat);

    expect(detail.heaviest).toMatchObject({ weightKg: 110, reps: 1, workoutId: heavy.id });
    expect(detail.bestE1rm).toMatchObject({ weightKg: 100, reps: 5, e1rm: 116.67 });
    expect(detail.repMaxes.map(({ reps, weightKg }) => ({ reps, weightKg }))).toEqual([
      { reps: 1, weightKg: 110 },
      { reps: 5, weightKg: 100 },
    ]);
    expect(detail.sessions.map(({ workoutId, workoutName, records }) => ({ workoutId, workoutName, records }))).toEqual(
      [
        { workoutId: heavy.id, workoutName: 'Legs', records: ['heaviest'] },
        { workoutId: expect.any(String), workoutName: 'Legs', records: [] },
      ],
    );
    expect(detail.sessions[0]!.activityId).toEqual(expect.any(String));
    expect(detail.e1rmSeries.map(({ e1rm, weightKg, reps }) => ({ e1rm, weightKg, reps }))).toEqual([
      { e1rm: 116.67, weightKg: 100, reps: 5 },
      { e1rm: 110, weightKg: 110, reps: 1 },
    ]);
  });

  it('lists the lifts trained lately before the ones trained more, years ago', async () => {
    const user = await factory.newUser();
    const yearsAgo = -3 * 365 * 24 * 60;
    for (const offset of [0, 60, 120]) {
      await lift(user.id, yearsAgo + offset, [[60, 5]], true, bench);
    }
    await lift(user.id, 0, [[100, 5]]);

    const bests = await sut.listBests(user.id);

    expect(bests.map(({ exercise }) => exercise.id)).toEqual([squat, bench]);
    expect(bests[1]).toMatchObject({ exercise: { useCount: 3 }, lastTrainedAt: at(yearsAgo + 120) });
  });

  it('ranks lifts always trained together by name, however long ago that was', async () => {
    const user = await factory.newUser();
    for (const minute of [-9000, -5000, -3000, 0]) {
      const { id } = await lift(user.id, minute, [[100, 5]], false);
      const blockId = crypto.randomUUID();
      await sut.applyOps(user.id, id, [
        {
          opId: crypto.randomUUID(),
          at: at(minute),
          type: 'block.upsert',
          id: blockId,
          exerciseId: bench,
          position: 2,
          supersetKey: null,
          restSeconds: null,
          note: null,
        },
        setOp(blockId, 1, 60, 5, at(minute + 5)),
      ]);
      await sut.finish(user.id, id, { endedAt: at(minute + 30) });
    }
    // An import can bring a workout with any date.
    await db
      .updateTable('strength_workout')
      .set({ started_at: new Date('1600-01-01T00:00:00Z') })
      .where('started_at', '=', new Date(at(-9000)))
      .execute();

    const bests = await sut.listBests(user.id);

    expect(bests.map(({ exercise }) => exercise.name)).toEqual(['Bench press', 'Squat']);
  });

  it('finds the same bests from the sets that can decide them as from every set', async () => {
    const user = await factory.newUser();
    // Few weights and many reps, so ties, singles, sets past the estimate's limit and equal grams all come up.
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
    const weights = [null, 0, 0.1, 0.11, 60, 60.0004, 62.5, 80, 100, 102.0583, 102.0584];
    for (let index = 0; index < 12; index++) {
      const { id, blockId } = await lift(user.id, index * 60, [[60, 1]], false, index % 3 === 0 ? bench : squat);
      const ops = Array.from({ length: 25 }, (_, position) => ({
        ...setOp(blockId, position + 2, 0, next(16), next(12) === 0 ? null : at(index * 60 + 2)),
        weightKg: weights[next(weights.length)],
        kind: (['working', 'working', 'working', 'warmup', 'drop'] as const)[next(5)],
        failed: next(10) === 0,
      }));
      await sut.applyOps(user.id, id, ops);
      await sut.finish(user.id, id, { endedAt: at(index * 60 + 30) });
    }
    const repository = new StrengthRepository(db);
    const ids = [squat, bench];
    const all = await repository.listHistorySets(user.id, ids);
    // While the records are not known to be current, the bests come from the sets.
    await db.deleteFrom('strength_record_state').where('user_id', '=', user.id).execute();
    const deciding = await repository.listBestSets(user.id, ids, 'epley');

    expect(deciding.length).toBeLessThan(all.length / 5);
    for (const exercise of ids) {
      const of = <T extends { exercise_id: string }>(sets: T[]) => sets.filter((set) => set.exercise_id === exercise);
      for (const formula of ['epley', 'brzycki'] as const) {
        expect(foldBests(of(deciding), formula)).toEqual(foldBests(of(all), formula));
      }
    }
  });

  it('leaves the records alone when only the name of a finished workout changes', async () => {
    const user = await factory.newUser();
    await lift(user.id, 0, [[100, 5]]);
    const { id } = await lift(user.id, 60, [[110, 5]]);
    const { workout } = await sut.get(user.id, id);
    const recompute = vi.spyOn(StrengthRepository.prototype, 'listFinishedLifts');

    const renamed = await sut.editFinished(user.id, id, {
      revision: workout.revision,
      name: 'Heavy day',
      notes: null,
      ops: [],
    });

    expect(recompute).not.toHaveBeenCalled();
    expect(workout.summary?.recordCount).toBe(2);
    expect(renamed.workout).toMatchObject({ name: 'Heavy day', summary: workout.summary, records: workout.records });
  });

  it('writes only the records an edit changes, for both the old and the new exercise of a block', async () => {
    const user = await factory.newUser();
    const first = await lift(user.id, 0, [[100, 5]]);
    const middle = await lift(user.id, 60, [[110, 5]]);
    const later = await lift(user.id, 120, [[105, 5]]);
    await lift(user.id, 180, [[60, 5]], true, bench);
    const before = await storedRecords(db);
    const { workout } = await sut.get(user.id, middle.id);

    await sut.editFinished(user.id, middle.id, {
      revision: workout.revision,
      name: 'Bench after all',
      notes: null,
      ops: [
        {
          opId: crypto.randomUUID(),
          at: at(200),
          type: 'block.upsert',
          id: middle.blockId,
          exerciseId: bench,
          position: 1,
          supersetKey: null,
          restSeconds: null,
          note: null,
        },
      ],
    });

    const after = await storedRecords(db);
    // 110 kg is now the first bench press, 105 kg the squat to beat 100 kg, and 60 kg no record.
    expect(after.filter((record) => record.exercise_id === bench).map((record) => record.workout_id)).toEqual([
      middle.id,
      middle.id,
    ]);
    await expect(sut.get(user.id, later.id)).resolves.toMatchObject({ workout: { summary: { recordCount: 2 } } });
    const kept = after.filter((record) => record.workout_id === first.id);
    expect(kept).toHaveLength(2);
    expect(before).toEqual(expect.arrayContaining(kept));
    await sut.handleRecordsRecompute({ userId: user.id });
    expect(await storedRecords(db)).toEqual(after);
  });

  it('searches the records of only the lifts an edit changes, unless the records were not current', async () => {
    // The records are not searched again by a job.
    vi.spyOn(testApp.get(PgBossJobRepository), 'queue').mockResolvedValue();
    const user = await factory.newUser();
    const row = await exerciseId(db, 'barbell_row');
    await train(user.id, 0, [
      [squat, 100, 5],
      [bench, 60, 5],
      [row, 50, 5],
    ]);
    const [{ id }] = await db.selectFrom('strength_workout').select('id').execute();
    const search = vi.spyOn(StrengthRepository.prototype, 'listFinishedLifts');
    let minute = 100;
    const edit = async (changes: (set: WorkoutSet) => Partial<WorkoutSet>) => {
      const { workout } = await sut.get(user.id, id);
      const block = workout.blocks.find(({ exerciseId }) => exerciseId === bench)!;
      const [set] = block.sets;
      search.mockClear();
      const { workout: edited } = await sut.editFinished(user.id, id, {
        revision: workout.revision,
        name: workout.name,
        notes: null,
        ops: [
          {
            ...set,
            ...changes(set),
            type: 'set.upsert',
            opId: crypto.randomUUID(),
            at: at(++minute),
            blockId: block.id,
          },
        ],
      });
      return { searched: search.mock.calls.map((call) => call[2]?.toSorted()), edited };
    };

    await expect(edit(({ weightKg }) => ({ weightKg: weightKg! + 5 }))).resolves.toMatchObject({ searched: [[bench]] });
    // A warm-up holds no record. The workout still says how many the other lifts hold.
    await edit(() => ({ kind: 'warmup' }));
    await expect(edit(() => ({ weightKg: 40 }))).resolves.toMatchObject({
      searched: [],
      edited: { summary: { recordCount: 4 } },
    });

    await db.deleteFrom('strength_record_state').execute();
    await expect(edit(() => ({ weightKg: 45 }))).resolves.toMatchObject({ searched: [[squat, bench, row].toSorted()] });
  });

  it.each([5, 11, 29])(
    'leaves the same records after each random edit as a search of every lift (seed %i)',
    { timeout: 120_000 },
    async (start) => {
      // The records are searched again when the test says so.
      vi.spyOn(testApp.get(PgBossJobRepository), 'queue').mockResolvedValue();
      const user = await factory.newUser();
      const lifts = [squat, bench, await exerciseId(db, 'barbell_row'), await exerciseId(db, 'barbell_deadlift')];
      let seed = start;
      const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
      const pick = <T>(values: readonly T[]) => values[next(values.length)]!;
      for (let index = 0; index < 5; index++) {
        // One lift is done twice in each workout.
        await train(
          user.id,
          index * 60,
          [...lifts, pick(lifts)].map((exercise) => [exercise, 60 + 5 * next(6), 1 + next(8)]),
        );
      }
      const workouts = await db.selectFrom('strength_workout').select('id').orderBy('id').execute();
      const stored = async () => {
        const records = await storedRecords(db);
        const counts = await db
          .selectFrom('strength_workout')
          .select(['id', sql<number>`(summary ->> 'recordCount')::integer`.as('records')])
          .orderBy('id')
          .execute();
        // A record that is written again gets a new id.
        return { counts, records: records.map(({ id: _, ...record }) => record) };
      };

      let clock = 1000;
      const op = () => ({ opId: crypto.randomUUID(), at: at(++clock) });
      let changes = 0;
      for (let step = 0; step < 40; step++) {
        const { workout } = await sut.get(user.id, pick(workouts).id);
        const block = pick(workout.blocks);
        const other = pick(workout.blocks);
        const set = block.sets.length > 0 ? pick(block.sets) : undefined;
        const upsertBlock = (values: Partial<typeof block>) => {
          const { sets: _, ...rest } = { ...block, ...values };
          return { ...op(), ...rest, type: 'block.upsert' as const };
        };
        const upsertSet = (values: Partial<WorkoutSet> & { blockId?: string }) =>
          set ? [{ ...op(), ...set, blockId: block.id, ...values, type: 'set.upsert' as const }] : [];
        const added = crypto.randomUUID();
        const edits: Record<string, () => Parameters<typeof sut.editFinished>[2]['ops']> = {
          weight: () => upsertSet({ weightKg: pick([0, 60, 62.5, 75, 85, 90, 120]) }),
          reps: () => upsertSet({ reps: 1 + next(12) }),
          kind: () => upsertSet({ kind: pick(['working', 'warmup', 'drop']) }),
          failed: () => upsertSet({ failed: next(2) === 0 }),
          effort: () => upsertSet({ rpe: 6 + next(4) }),
          time: () => upsertSet({ completedAt: at(++clock) }),
          move: () => upsertSet({ blockId: other.id, position: 1 + next(4) }),
          place: () => upsertSet({ position: 1 + next(4) }),
          add: () => [setOp(block.id, 1 + next(4), 60 + 5 * next(8), 1 + next(10), at(++clock))],
          remove: () => (set ? [{ ...op(), type: 'set.delete' as const, id: set.id }] : []),
          again: () => (set ? [{ ...op(), type: 'set.delete' as const, id: set.id }, ...upsertSet({})] : []),
          againFromAnotherBlock: () =>
            block.id === other.id || workout.blocks.length < 4
              ? []
              : [
                  ...upsertSet({ blockId: other.id }),
                  { ...op(), type: 'block.delete' as const, id: other.id },
                  ...upsertSet({}),
                ],
          exercise: () => [upsertBlock({ exerciseId: pick(lifts) })],
          order: () => [upsertBlock({ position: 1 + next(7) })],
          superset: () => [upsertBlock({ supersetKey: pick([null, crypto.randomUUID()]) })],
          addBlock: () => [
            { ...upsertBlock({ exerciseId: pick(lifts), position: 1 + next(7) }), id: added },
            setOp(added, 1, 60 + 5 * next(8), 1 + next(10), at(++clock)),
          ],
          removeBlock: () =>
            workout.blocks.length > 3 ? [{ ...op(), type: 'block.delete' as const, id: block.id }] : [],
        };
        const chosen = Array.from({ length: 1 + next(3) }, () => pick(Object.keys(edits)));
        const before = await stored();
        await sut.editFinished(user.id, workout.id, {
          revision: workout.revision,
          name: workout.name,
          notes: null,
          ops: chosen.flatMap((name) => edits[name]()),
        });

        const after = await stored();
        changes += JSON.stringify(after) === JSON.stringify(before) ? 0 : 1;
        await search(user.id);
        expect(await stored(), `step ${step}: ${chosen.join(', ')}`).toEqual(after);
      }
      // The comparison is worth something only if many edits changed records.
      expect(changes).toBeGreaterThan(10);
    },
  );

  it('finds the records again when the estimated max formula changes', async () => {
    const user = await factory.newUser();
    await lift(user.id, 0, [[100, 5]]);
    const queue = vi.spyOn(testApp.get(PgBossJobRepository), 'queue').mockResolvedValue();

    await sut.updatePreferences(user.id, { e1rmFormula: 'epley', defaultRestSeconds: 90 });
    expect(queue).not.toHaveBeenCalled();
    await sut.updatePreferences(user.id, { e1rmFormula: 'brzycki' });

    expect(queue).toHaveBeenCalledExactlyOnceWith(
      { name: JobName.StrengthRecordsRecompute, data: { userId: user.id } },
      { transaction: expect.anything() },
    );
    await sut.handleRecordsRecompute({ userId: user.id });
    const [best] = await sut.listBests(user.id);
    expect(best?.e1rm?.value).toBe(112.5);
  });

  it('keeps the old formula when the records cannot be queued for a new search', async () => {
    const user = await factory.newUser();
    await sut.updatePreferences(user.id, { e1rmFormula: 'epley' });
    vi.spyOn(testApp.get(PgBossJobRepository), 'queue').mockRejectedValueOnce(new Error('connection lost'));

    await expect(sut.updatePreferences(user.id, { e1rmFormula: 'brzycki' })).rejects.toThrow();

    expect(await sut.getPreferences(user.id)).toMatchObject({ e1rmFormula: 'epley' });
  });

  it('adds up every pause of one batch of edits', async () => {
    const user = await factory.newUser();
    const { id } = await lift(user.id, 0, [], false);
    const update = (minute: number, values: { paused?: boolean; notes?: string }) => ({
      opId: crypto.randomUUID(),
      at: at(minute),
      type: 'workout.update' as const,
      ...values,
    });

    const { revision } = await sut.applyOps(user.id, id, [
      update(1, { paused: true, notes: 'phone rang' }),
      update(3, { paused: false }),
      update(5, { paused: true }),
      update(6, { paused: false }),
      update(8, { paused: true }),
    ]);

    await expect(sut.get(user.id, id)).resolves.toMatchObject({
      workout: { revision, notes: 'phone rang', pausedSeconds: 180, pausedAt: at(8) },
    });
  });

  it('rebuilds later records when an older finished set is corrected and rejects stale edits', async () => {
    const user = await factory.newUser();
    const first = await lift(user.id, 0, [[100, 5]]);
    const later = await lift(user.id, 60, [[95, 5]]);
    const { workout } = await sut.get(user.id, first.id);
    const set = workout.blocks[0]!.sets[0]!;
    const input = {
      revision: workout.revision,
      name: 'Corrected lift',
      notes: null,
      ops: [
        {
          ...set,
          type: 'set.upsert' as const,
          opId: crypto.randomUUID(),
          at: at(120),
          blockId: first.blockId,
          weightKg: 90,
        },
      ],
    };
    await expect(sut.editFinished(user.id, workout.id, input)).resolves.toMatchObject({
      workout: { name: 'Corrected lift', summary: { volumeKg: 450 } },
    });
    await expect(sut.get(user.id, later.id)).resolves.toMatchObject({ workout: { summary: { recordCount: 2 } } });
    await expect(sut.editFinished(user.id, workout.id, input)).rejects.toThrow('Reload it before editing');
  });

  it('counts warm-ups and failed sets among the sets and in the weight lifted', async () => {
    const user = await factory.newUser();
    const id = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    await sut.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60, name: 'Press' });
    await sut.applyOps(user.id, id, [
      {
        opId: crypto.randomUUID(),
        at: at(0),
        type: 'block.upsert',
        id: blockId,
        exerciseId: squat,
        position: 1,
        supersetKey: null,
        restSeconds: null,
        note: null,
      },
      { ...setOp(blockId, 1, 20, 5, at(1)), kind: 'warmup' },
      { ...setOp(blockId, 2, 42.5, 4, at(2)), failed: true },
      { ...setOp(blockId, 3, 42.5, 3, at(3)), failed: true },
    ]);

    const finished = await sut.finish(user.id, id, { endedAt: at(30) });

    expect(finished.workout.summary).toMatchObject({
      setCount: 3,
      workingSets: 2,
      reps: 12,
      volumeKg: 397.5,
      recordCount: 0,
      // A failed set lifted its weight, but is no top set.
      topSets: [],
    });
  });

  it('shows a workout in progress to followers, and hides it when the lifter stops sharing', async () => {
    const lifter = await factory.newUser();
    const follower = await factory.newUser();
    const stranger = await factory.newUser();
    await follow(db, follower.id, lifter.id);
    const { id } = await lift(lifter.id, 0, [[100, 5]], false);

    const seen = await live.list(follower.id);
    expect(seen).toEqual([
      expect.objectContaining({
        athlete: expect.objectContaining({ id: lifter.id }),
        strength: expect.objectContaining({
          workoutId: id,
          setsDone: 1,
          exercises: [expect.objectContaining({ exerciseName: 'Squat', marks: ['record'] })],
        }),
      }),
    ]);
    await expect(live.list(stranger.id)).resolves.toEqual([]);
    await expect(sut.getLiveView(follower.id, id)).resolves.toMatchObject({
      blocks: [{ exerciseName: 'Squat', equipment: 'barbell', barKg: 20, sets: [{ weightKg: 100, reps: 5 }] }],
    });
    await expect(sut.getLiveView(stranger.id, id)).rejects.toThrow('Workout not found');

    await sut.updatePreferences(lifter.id, { shareLive: false });
    await expect(live.list(follower.id)).resolves.toEqual([]);
    await expect(sut.getLiveView(follower.id, id)).rejects.toThrow('Workout not found');
  });

  it("gives a lift with no set that counted its equipment and the lifter's bar", async () => {
    const lifter = await factory.newUser();
    await sut.updateExercisePreference(lifter.id, squat, { barKg: 15 });
    const id = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    await sut.start(lifter.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60, name: 'Legs' });
    await sut.applyOps(lifter.id, id, [
      {
        opId: crypto.randomUUID(),
        at: at(0),
        type: 'block.upsert',
        id: blockId,
        exerciseId: squat,
        position: 1,
        supersetKey: null,
        restSeconds: null,
        note: null,
      },
      { ...setOp(blockId, 1, 140, 2, at(1)), failed: true },
    ]);
    await sut.finish(lifter.id, id, { endedAt: at(30) });

    await expect(sut.getLiveView(lifter.id, id)).resolves.toMatchObject({
      blocks: [{ exerciseName: 'Squat', equipment: 'barbell', barKg: 15, sets: [{ weightKg: 140, failed: true }] }],
    });
  });

  it('tells followers when a set lands, and only the owner about the workout itself', async () => {
    const lifter = await factory.newUser();
    const { id, blockId } = await lift(lifter.id, 0, [], false);
    const emit = vi.mocked(eventRepository.emit);
    emit.mockClear();

    await sut.applyOps(lifter.id, id, [setOp(blockId, 1, 100, 5, at(1))]);
    // A note changes nothing followers can see.
    emit.mockClear();
    await sut.applyOps(lifter.id, id, [
      { opId: crypto.randomUUID(), at: at(2), type: 'workout.update', notes: 'felt heavy' },
    ]);

    expect(emit.mock.calls.map(([event]) => event)).toEqual(['StrengthWorkoutUpdated']);
  });

  it('discards a workout in progress and frees the slot for the next one', async () => {
    const user = await factory.newUser();
    const { id } = await lift(user.id, 0, [[60, 5]], false);

    await sut.discard(user.id, id);

    await expect(sut.getActive(user.id)).resolves.toEqual({ active: null });
    await expect(
      sut.start(user.id, { id: crypto.randomUUID(), startedAt: at(5), timezoneOffsetMinutes: null }),
    ).resolves.toBeDefined();
  });

  it('starts from a routine with its planned sets open', async () => {
    const user = await factory.newUser();
    const routine = await sut.createRoutine(user.id, {
      name: 'Push day',
      notes: null,
      position: 0,
      plan: {
        blocks: [
          {
            exerciseId: bench,
            supersetKey: null,
            restSeconds: 180,
            note: null,
            sets: [
              { kind: 'warmup', targetReps: 5, targetWeightKg: 40, targetRpe: null },
              { kind: 'working', targetReps: 5, targetWeightKg: 80, targetRpe: 8 },
            ],
          },
        ],
      },
    });

    const started = await sut.start(user.id, {
      id: crypto.randomUUID(),
      startedAt: at(0),
      timezoneOffsetMinutes: null,
      routineId: routine.id,
    });

    expect(started.workout.name).toBe('Push day');
    expect(started.workout.blocks).toEqual([
      expect.objectContaining({
        exerciseId: bench,
        restSeconds: 180,
        sets: [
          expect.objectContaining({ kind: 'warmup', targetWeightKg: 40, targetRpe: null, completedAt: null }),
          expect.objectContaining({ kind: 'working', targetWeightKg: 80, targetRpe: 8, completedAt: null }),
        ],
      }),
    ]);
    expect(started.context.exercises.map((exercise) => exercise.name)).toEqual(['Bench press']);
  });

  it('repeats a workout with the effort logged last time as its target, kept through edits that leave it out', async () => {
    const user = await factory.newUser();
    const id = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    await sut.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: null, name: 'Legs' });
    await sut.applyOps(user.id, id, [
      {
        opId: crypto.randomUUID(),
        at: at(0),
        type: 'block.upsert',
        id: blockId,
        exerciseId: squat,
        position: 1,
        supersetKey: null,
        restSeconds: null,
        note: null,
      },
      { ...setOp(blockId, 1, 100, 5, at(1)), rpe: 7.5 },
      { ...setOp(blockId, 2, 100, 5, at(2)), rir: 1 },
      setOp(blockId, 3, 100, 5, at(3)),
    ]);
    await sut.finish(user.id, id, { endedAt: at(30) });

    const repeated = await sut.start(user.id, {
      id: crypto.randomUUID(),
      startedAt: at(60),
      timezoneOffsetMinutes: null,
      repeatWorkoutId: id,
    });
    const sets = repeated.workout.blocks[0].sets;
    expect(sets.map((set) => [set.targetRpe, set.rpe, set.rir])).toEqual([
      [7.5, null, null],
      [9, null, null],
      [null, null, null],
    ]);

    const [first] = sets;
    await sut.applyOps(user.id, repeated.workout.id, [
      {
        ...setOp(repeated.workout.blocks[0].id, first.position, 100, 5, at(61)),
        id: first.id,
        rpe: 8,
      },
    ]);
    const after = await sut.get(user.id, repeated.workout.id);
    expect(after.workout.blocks[0].sets[0]).toEqual(expect.objectContaining({ rpe: 8, targetRpe: 7.5 }));
  });

  it('keeps custom exercise names unique per user', async () => {
    const user = await factory.newUser();
    const other = await factory.newUser();

    await sut.createExercise(user.id, {
      name: 'Zercher squat',
      equipment: 'barbell',
      measure: 'weight_reps',
      category: 'legs',
      unilateral: false,
    });
    await expect(
      sut.createExercise(user.id, {
        name: 'zercher squat',
        equipment: 'barbell',
        measure: 'weight_reps',
        category: 'legs',
        unilateral: false,
      }),
    ).rejects.toThrow('already have an exercise');
    await expect(
      sut.createExercise(other.id, {
        name: 'Zercher squat',
        equipment: 'barbell',
        measure: 'weight_reps',
        category: 'legs',
        unilateral: false,
      }),
    ).resolves.toMatchObject({ custom: true });
    const found = await sut.listExercises(other.id, 'zercher');
    expect(found.map((exercise) => exercise.name)).toEqual(['Zercher squat']);
  });

  it("sums a person's month in its local time, with strength volume and no distance", async () => {
    const user = await factory.newUser();
    const stranger = await factory.newUser();
    const lateNovember = new Date('2026-11-30T23:30:00.000Z');
    const utcRun = await factory.newActivity(user.id, lateNovember, 'UTC run', [], {
      distance: 5000,
      moving_time: 1500,
    });
    const cetRun = await factory.newActivity(user.id, lateNovember, 'CET run', [], {
      distance: 8000,
      moving_time: 2400,
    });
    const unknownRun = await factory.newActivity(user.id, lateNovember, 'Unknown zone run', [], {
      distance: 3000,
      moving_time: 900,
    });
    await db.updateTable('activity').set({ timezone_offset_minutes: 60 }).where('id', '=', cetRun).execute();
    await db.updateTable('activity').set({ timezone_offset_minutes: null }).where('id', '=', unknownRun).execute();
    await lift(user.id, 0, [
      [100, 5],
      [100, 5],
    ]);

    const { months } = await activities.profileTotals(user.id, user.id, { timeZone: 'Europe/Stockholm' });

    expect(utcRun).toBeTruthy();
    expect(months).toEqual([
      { month: '2026-12', sport: 'run', count: 2, distance: 11_000, movingTime: 3300, volumeKg: 0 },
      { month: '2026-12', sport: 'weight_training', count: 1, distance: 0, movingTime: 1800, volumeKg: 1000 },
      { month: '2026-11', sport: 'run', count: 1, distance: 5000, movingTime: 1500, volumeKg: 0 },
    ]);
    await expect(activities.profileTotals(stranger.id, user.id, { timeZone: 'UTC' })).rejects.toThrow(
      'Person does not exist',
    );
  });

  it("gives a followed person's fastest 5 km, longest ride and strongest lifts, and hides them from strangers", async () => {
    const user = await factory.newUser();
    const follower = await factory.newUser();
    const stranger = await factory.newUser();
    await follow(db, follower.id, user.id);
    const fiveK = [
      { type: StreamType.Distance, data: [0, 2500, 5000] },
      { type: StreamType.Time, data: [0, 750, 1500] },
    ];
    const run = await factory.newActivity(user.id, new Date('2026-11-01T08:00:00.000Z'), 'Parkrun', fiveK, {
      distance: 5000,
      elapsed_time: 1500,
      moving_time: 1500,
    });
    const ride = await factory.newActivity(
      user.id,
      new Date('2026-11-02T08:00:00.000Z'),
      'Long ride',
      [],
      { distance: 92_000 },
      ActivityType.Ride,
    );
    await lift(user.id, 0, [[140, 3]]);
    await lift(user.id, 60, [[100, 5]], true, bench);

    const records = await activities.profileEnduranceRecords(follower.id, user.id);
    const lifts = await sut.profileBests(follower.id, user.id);

    expect(records.run5k).toMatchObject({ activityId: run, activityName: 'Parkrun' });
    expect(records.longestRide).toMatchObject({ activityId: ride, value: 92_000 });
    expect(lifts.map(({ exercise }) => exercise.id)).toEqual([squat, bench]);
    await expect(activities.profileEnduranceRecords(stranger.id, user.id)).rejects.toThrow('Person does not exist');
    await expect(sut.profileBests(stranger.id, user.id)).rejects.toThrow('Person does not exist');
  });

  describe('bests read from the records', () => {
    // The records are searched again when a test says so, not whenever the job gets its turn.
    beforeEach(() => {
      vi.spyOn(testApp.get(PgBossJobRepository), 'queue').mockResolvedValue();
    });

    it.each([3, 17])(
      'gives the bests of every set after each step of a random history (seed %i)',
      { timeout: 120_000 },
      async (start) => {
        const user = await factory.newUser();
        const other = await factory.newUser();
        await lift(other.id, 0, [[300, 12]]);
        let seed = start;
        const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
        const pick = <T>(values: readonly T[]) => values[next(values.length)]!;
        const weights = [null, 0, 0.1, 0.11, 60, 60.0004, 62.5, 80, 98, 100, 100.2, 102.0583, 102.0584, 118, 135];
        const queue = vi.mocked(testApp.get(PgBossJobRepository).queue);
        let clock = 5000;

        const randomSet = (blockId: string, position: number) => ({
          ...setOp(blockId, position, 0, next(17), at(++clock)),
          weightKg: pick(weights),
          kind: pick(['working', 'working', 'working', 'warmup', 'drop'] as const),
          failed: next(8) === 0,
        });
        const finishedOnes = () =>
          db
            .selectFrom('strength_workout')
            .select('id')
            .where('user_id', '=', user.id)
            .where('status', '=', 'finished')
            .orderBy('id')
            .execute();
        const pickFinished = async () => {
          const workouts = await finishedOnes();
          return workouts.length === 0 ? undefined : pick(workouts).id;
        };

        const steps = {
          finish: async () => {
            // Often earlier than workouts already finished.
            const one = await lift(user.id, next(4000), [[60, 1]], false, pick([squat, bench]));
            await sut.applyOps(
              user.id,
              one.id,
              Array.from({ length: 1 + next(5) }, (_, index) => randomSet(one.blockId, index + 2)),
            );
            const end = { endedAt: at(9000) };
            await (next(4) === 0
              ? Promise.all([sut.finish(user.id, one.id, end), sut.finish(user.id, one.id, end)])
              : sut.finish(user.id, one.id, end));
          },
          edit: async () => {
            const id = await pickFinished();
            if (!id) {
              return;
            }
            const { workout } = await sut.get(user.id, id);
            const block = workout.blocks[0]!;
            const set = pick(block.sets);
            await sut.editFinished(user.id, id, {
              revision: workout.revision,
              name: workout.name,
              notes: null,
              ops: [
                [{ ...randomSet(block.id, set.position), id: set.id }],
                [randomSet(block.id, 100 + clock)],
                [
                  randomSet(block.id, 100 + clock),
                  { opId: crypto.randomUUID(), at: at(++clock), type: 'set.delete' as const, id: set.id },
                ],
                [
                  {
                    opId: crypto.randomUUID(),
                    at: at(++clock),
                    type: 'block.upsert' as const,
                    id: block.id,
                    exerciseId: pick([squat, bench]),
                    position: 1,
                    supersetKey: null,
                    restSeconds: null,
                    note: null,
                  },
                ],
                [],
              ][next(5)]!,
            });
          },
          remove: async () => {
            const id = await pickFinished();
            if (id) {
              await remove(user.id, id);
            }
          },
          import: async (fails = next(3) === 0) => {
            const rows = Array.from({ length: 1 + next(3) }, () => {
              const from = next(400_000) * 60_000 + ms(-500_000);
              return Array.from({ length: 1 + next(3) }, () =>
                [
                  'Import',
                  from,
                  from + 1_800_000,
                  pick(['Squat', 'Bench Press']),
                  '',
                  pick(weights) ?? '',
                  1 + next(15),
                  next(4) === 0,
                  next(8) === 0,
                  from + 60_000,
                  '',
                  '',
                  '',
                ].join(','),
              );
            }).flat();
            const header =
              'workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form';
            const search = vi.spyOn(StrengthRepository.prototype, 'listFinishedLifts');
            if (fails) {
              search.mockRejectedValueOnce(new Error('connection lost'));
            }
            const job = { userId: user.id, importId: crypto.randomUUID(), csv: [header, ...rows].join('\r\n') };
            await sut.handleStrengthLogImport(job).catch((error: unknown) => {
              if (!fails) {
                throw error;
              }
            });
            search.mockRestore();
          },
          formula: async () => {
            await sut.updatePreferences(user.id, { e1rmFormula: pick(['epley', 'brzycki']) });
          },
          search: async () => {
            if (
              queue.mock.calls.every(([job]) => (job as { name: string }).name !== JobName.StrengthRecordsRecompute)
            ) {
              return;
            }
            queue.mockClear();
            await search(user.id);
          },
        };
        const { finish, edit, remove: removal, import: importing, formula, search: searching } = steps;
        const run = async (step: () => Promise<void>) =>
          next(5) === 0 && step !== importing && step !== searching && step !== formula
            ? asPreviousServer(user.id, step)
            : step();

        let read = 0;
        for (let step = 0; step < 45; step++) {
          if (next(5) === 0) {
            // An edit can be told that its workout changed or went. A deletion does not wait for the history lock, so who
            // writes records of the deleted workout can fail; the deletion queues another search.
            const results = await Promise.allSettled([
              finish(),
              pick([edit, removal, () => importing(false), searching, formula])(),
              pick([edit, removal, searching])(),
            ]);
            for (const result of results) {
              if (result.status === 'rejected') {
                expect(String(result.reason)).toMatch(
                  /[Nn]ot found|changed\. Reload|strength_record_\w+_fkey|deadlock detected/,
                );
              }
            }
          } else {
            await run(pick([finish, finish, finish, edit, edit, removal, importing, formula, searching, searching]));
          }
          const current = await recordState(db, user.id);
          read += current ? 1 : 0;
          await expectBestsOfEverySet(user.id, await pickFinished());
        }
        // The comparison is worth something only if the records were what was read much of the time.
        expect(read).toBeGreaterThan(5);
        await search(user.id);
        const { e1rmFormula } = await sut.getPreferences(user.id);
        expect(await recordState(db, user.id)).toBe(e1rmFormula);
        await expectBestsOfEverySet(user.id);
      },
    );

    it('reads the sets after the previous server wrote, until the records are searched again', async () => {
      const user = await factory.newUser();
      const { id } = await lift(user.id, 0, [[100, 5]]);
      expect(await recordState(db, user.id)).toBe('epley');
      const queue = vi.mocked(testApp.get(PgBossJobRepository).queue);
      queue.mockClear();

      const heavy = await asPreviousServer(user.id, () => lift(user.id, 60, [[150, 5]]));
      expect(await recordState(db, user.id)).toBeUndefined();
      expect(await bestsOf(user.id)).toEqual({ e1rm: 175, heaviestKg: 150 });

      const less = await lift(user.id, 120, [[140, 5]]);
      expect(await recordsOf(less.id)).toEqual([]);
      expect(queue.mock.calls.map(([job]) => job)).toContainEqual({
        name: JobName.StrengthRecordsRecompute,
        data: { userId: user.id },
      });
      await search(user.id);
      expect(await recordState(db, user.id)).toBe('epley');

      await asPreviousServer(user.id, () => remove(user.id, heavy.id));
      expect(await recordState(db, user.id)).toBeUndefined();
      expect(await bestsOf(user.id)).toEqual({ e1rm: 163.33, heaviestKg: 140 });
      await asPreviousServer(user.id, () => remove(user.id, less.id));
      await asPreviousServer(user.id, () => remove(user.id, id));
      expect(await bestsOf(user.id)).toEqual({ e1rm: null, heaviestKg: null });
    });

    it('reads them from the records only, and tells nothing lifted from nothing known', async () => {
      const user = await factory.newUser();
      await search(user.id);
      expect(await bestsOf(user.id)).toEqual({ e1rm: null, heaviestKg: null });
      const { id } = await lift(user.id, 0, [[100, 5]]);

      expect(await bestsOf(user.id)).toEqual({ e1rm: 116.67, heaviestKg: 100 });
      // Without its records the workout is not seen, so its sets are not read.
      await db.deleteFrom('strength_record').where('workout_id', '=', id).execute();
      expect(await bestsOf(user.id)).toEqual({ e1rm: null, heaviestKg: null });
      await db.deleteFrom('strength_record_state').where('user_id', '=', user.id).execute();
      expect(await bestsOf(user.id)).toEqual({ e1rm: 116.67, heaviestKg: 100 });
    });

    it('gives a set its records while those of a deleted workout have not been searched again', async () => {
      const user = await factory.newUser();
      await lift(user.id, 0, [[100, 5]]);
      const best = await lift(user.id, 60, [[110, 5]]);
      await lift(user.id, 120, [[105, 5]]);
      await search(user.id);
      await remove(user.id, best.id);

      // 105 kg has no record, as 110 kg came before it, but is what there is to beat now.
      const less = await lift(user.id, 180, [[103, 5]]);
      expect(await recordsOf(less.id)).toEqual([]);
      const more = await lift(user.id, 240, [[107, 5]]);
      expect(await recordsOf(more.id)).toEqual([
        ['e1rm', 124.83, 122.5],
        ['heaviest', 107, 105],
      ]);
      const stored = await storedRecords(db);
      await search(user.id);
      expect(await recordState(db, user.id)).toBe('epley');
      expect(await storedRecords(db)).toEqual(expect.arrayContaining(stored));
      await expectBestsOfEverySet(user.id);
    });

    it('gives a set its records while those of another formula have not been searched again', async () => {
      const user = await factory.newUser();
      // 98 × 12 is an estimated 137.2 kg by Epley, less than 118 × 5 gives, and 141.12 kg by Brzycki, more than it gives.
      await lift(user.id, 0, [
        [118, 5],
        [98, 15],
        [98, 12],
      ]);
      await search(user.id);
      expect(await recordState(db, user.id)).toBe('epley');
      await expectBestsOfEverySet(user.id);

      // Back and forth without a workout between, the records are what they were.
      await sut.updatePreferences(user.id, { e1rmFormula: 'brzycki' });
      expect(await bestsOf(user.id)).toMatchObject({ e1rm: 141.12 });
      await sut.updatePreferences(user.id, { e1rmFormula: 'epley' });
      expect(await bestsOf(user.id)).toMatchObject({ e1rm: 137.67 });
      expect(await recordState(db, user.id)).toBe('epley');

      await sut.updatePreferences(user.id, { e1rmFormula: 'brzycki' });
      const next = await lift(user.id, 60, [[125, 5]]);
      expect(await recordsOf(next.id)).toEqual([['heaviest', 125, 118]]);
      // Found with the other formula, so going back does not make the records current.
      await sut.updatePreferences(user.id, { e1rmFormula: 'epley' });
      expect(await recordState(db, user.id)).toBeUndefined();
      await expectBestsOfEverySet(user.id);
      await search(user.id);
      await expectBestsOfEverySet(user.id);
    });

    it('gives a set its records after an import that failed before it searched them, and queues the search', async () => {
      const user = await factory.newUser();
      await lift(user.id, 0, [[80, 5]]);
      await search(user.id);
      const csv = [
        'workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form',
        `Import,${ms(-600)},${ms(-570)},Squat,,150,5,false,false,${ms(-590)},,,`,
      ].join('\r\n');
      vi.spyOn(StrengthRepository.prototype, 'listFinishedLifts').mockRejectedValueOnce(new Error('connection lost'));
      await expect(
        sut.handleStrengthLogImport({ userId: user.id, importId: crypto.randomUUID(), csv }),
      ).rejects.toThrow();
      expect(await recordState(db, user.id)).toBeUndefined();
      await expectBestsOfEverySet(user.id);

      const queue = vi.mocked(testApp.get(PgBossJobRepository).queue);
      queue.mockClear();
      const { id } = await lift(user.id, 60, [[140, 5]]);

      expect(await recordsOf(id)).toEqual([]);
      expect(queue).toHaveBeenCalledExactlyOnceWith(
        { name: JobName.StrengthRecordsRecompute, data: { userId: user.id } },
        { transaction: expect.anything() },
      );
      await search(user.id);
      queue.mockClear();
      await lift(user.id, 120, [[145, 5]]);
      expect(queue).not.toHaveBeenCalled();
      await expectBestsOfEverySet(user.id);
    });

    // Deleting an activity does not wait for the history lock, so it can happen between any two statements.
    it('does not take the records for current when a workout is deleted while they are written', async () => {
      const user = await factory.newUser();
      await lift(user.id, 0, [[100, 5]]);
      const best = await lift(user.id, 60, [[110, 5]]);
      await lift(user.id, 120, [[105, 5]]);
      const again = await lift(user.id, 180, [[115, 5]]);
      const during = (method: 'insertRecords' | 'refreshSummaryRecordCounts', workoutId: string) => {
        const original = StrengthRepository.prototype[method] as (...values: unknown[]) => Promise<void>;
        vi.spyOn(StrengthRepository.prototype, method).mockImplementationOnce(async function (
          this: StrengthRepository,
          ...values: unknown[]
        ) {
          await original.apply(this, values);
          await remove(user.id, workoutId);
        });
      };

      during('refreshSummaryRecordCounts', again.id);
      await search(user.id);
      expect(await recordState(db, user.id)).toBeUndefined();
      await search(user.id);
      expect(await recordState(db, user.id)).toBe('epley');

      during('insertRecords', best.id);
      const next = await lift(user.id, 240, [[108, 5]]);
      expect(await recordState(db, user.id)).toBeUndefined();
      expect(await bestsOf(user.id)).toEqual({ e1rm: 126, heaviestKg: 108 });
      await search(user.id);
      expect(await recordsOf(next.id)).toEqual([
        ['e1rm', 126, 122.5],
        ['heaviest', 108, 105],
      ]);
    });

    it('gives each of two lifters who log and finish at once their own records', async () => {
      const users = [await factory.newUser(), await factory.newUser()];
      const results = await Promise.all(
        users.map(async (user, index) => {
          await lift(user.id, 0, [[100 + index * 50, 5]]);
          await search(user.id);
          return lift(user.id, 60, [[120 + index * 20, 5]]);
        }),
      );
      expect(await recordsOf(results[0]!.id)).toEqual([
        ['e1rm', 140, 116.67],
        ['heaviest', 120, 100],
      ]);
      expect(await recordsOf(results[1]!.id)).toEqual([]);
    });
  });

  it('shows the previous session of a lift done lately and of one done long ago', async () => {
    const user = await factory.newUser();
    await lift(user.id, 0, [[70, 5]], true, bench);
    await lift(user.id, 60, [[75, 5]], true, bench);
    for (let index = 2; index < 23; index++) {
      await lift(user.id, index * 60, [[100 + index, 5]]);
    }
    const id = crypto.randomUUID();
    await sut.start(user.id, { id, startedAt: at(2000), timezoneOffsetMinutes: 60, name: 'Both' });
    const block = (exercise: string, position: number) => ({
      opId: crypto.randomUUID(),
      at: at(2000),
      type: 'block.upsert' as const,
      id: crypto.randomUUID(),
      exerciseId: exercise,
      position,
      supersetKey: null,
      restSeconds: null,
      note: null,
    });
    const deadlift = await exerciseId(db, 'barbell_deadlift');
    await sut.applyOps(user.id, id, [block(squat, 1), block(bench, 2), block(deadlift, 3)]);

    const { context } = await sut.get(user.id, id);

    expect(
      context.previous.map(({ exerciseId: exercise, sets }) => [exercise, sets.map(({ weightKg }) => weightKg)]),
    ).toEqual(
      expect.arrayContaining([
        [squat, [122]],
        [bench, [75]],
      ]),
    );
    expect(context.previous).toHaveLength(2);
  });

  describe('profileBests', () => {
    let deadlift: string;
    let press: string;
    let row: string;

    beforeAll(async () => {
      deadlift = await exerciseId(db, 'barbell_deadlift');
      press = await exerciseId(db, 'barbell_overhead_press');
      row = await exerciseId(db, 'barbell_row');
    });

    it('looks up only the lifts with the highest estimated max, and skips one without an estimate', async () => {
      const user = await factory.newUser();
      // Twenty reps are too many to estimate a max from, so the row only has a heaviest set.
      await train(user.id, 0, [
        [squat, 140, 3],
        [bench, 100, 5],
        [deadlift, 180, 3],
        [press, 50, 5],
        [row, 300, 20],
      ]);
      const all = await sut.listBests(user.id);
      expect(all).toHaveLength(5);
      expect(all.find(({ exercise }) => exercise.id === row)).toMatchObject({ e1rm: null, heaviest: { value: 300 } });
      const byId = new Map(all.map((best) => [best.exercise.id, best]));
      const queries = spyOnQueries();

      const lifts = await sut.profileBests(user.id, user.id);

      expect(lifts).toEqual([byId.get(deadlift), byId.get(squat)]);
      expect(queries.records).toHaveBeenCalledOnce();
      expect(queries.exercises).toHaveBeenCalledExactlyOnceWith(user.id, [deadlift, squat]);
      expect(queries.recency).toHaveBeenCalledExactlyOnceWith(user.id, [deadlift, squat]);
    });

    it('decides a tie for the last place by how lately the lifts were trained, then by name', async () => {
      const user = await factory.newUser();
      const daysAgo = -200 * 24 * 60;
      await train(user.id, daysAgo, [[squat, 100, 5]]);
      await train(user.id, 0, [
        [press, 100, 5],
        [bench, 100, 5],
        [deadlift, 180, 3],
        [row, 60, 5],
      ]);
      const queries = spyOnQueries();
      const names = async (limit: number) => {
        const lifts = await sut.profileBests(user.id, user.id, limit);
        return lifts.map(({ exercise }) => exercise.name);
      };

      await expect(names(2)).resolves.toEqual(['Deadlift', 'Bench press']);
      const tied = [bench, deadlift, press, squat].toSorted();
      expect(queries.exercises.mock.lastCall![1].toSorted()).toEqual(tied);
      expect(queries.recency.mock.lastCall![1].toSorted()).toEqual(tied);
      await expect(names(3)).resolves.toEqual(['Deadlift', 'Bench press', 'Overhead press']);
      await expect(names(4)).resolves.toEqual(['Deadlift', 'Bench press', 'Overhead press', 'Squat']);

      // One more recent workout puts the squat ahead of the other two, though its record is the oldest.
      await train(user.id, 60, [[squat, 60, 5]]);
      await expect(names(2)).resolves.toEqual(['Deadlift', 'Squat']);
    });

    it('returns what there is when fewer lifts than the limit have an estimated max', async () => {
      const user = await factory.newUser();
      await expect(sut.profileBests(user.id, user.id)).resolves.toEqual([]);

      await train(user.id, 0, [[row, 60, 20]]);
      await expect(sut.profileBests(user.id, user.id)).resolves.toEqual([]);

      await train(user.id, 60, [[squat, 100, 5]]);
      const lifts = await sut.profileBests(user.id, user.id);
      expect(lifts.map(({ exercise }) => exercise.id)).toEqual([squat]);
    });
  });
});
