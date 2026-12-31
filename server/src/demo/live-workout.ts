import type { WorkerInvocationComposition } from 'src/composition.worker';
import { DEMO_LIVE_WORKOUT, findDemoExercises } from 'src/demo/demo-workouts';
import type { WorkoutOpDto } from 'src/dtos/strength.dto';
import { ConflictError, isUniqueViolation, NotFoundError } from 'src/errors';

const FIRST_SET_S = 45;
const WARMUP_SET_S = 90;
const WORKING_SET_S = 180;
const NEXT_EXERCISE_S = 60;
// How long the finished workout stays up before the next one starts.
const COOLDOWN_S = 180;

let clockS = FIRST_SET_S - WARMUP_SET_S;
// The plan with the second each set is checked off.
const PLAN = DEMO_LIVE_WORKOUT.exercises.map(({ key, sets }, exerciseIndex) => {
  clockS += exerciseIndex === 0 ? 0 : NEXT_EXERCISE_S;
  return {
    key,
    sets: sets.map((set) => {
      clockS += set.kind === 'warmup' ? WARMUP_SET_S : WORKING_SET_S;
      return { ...set, doneAtS: clockS };
    }),
  };
});

export const DEMO_LIVE_WORKOUT_CYCLE_MS = (clockS + COOLDOWN_S) * 1000;

// Every id follows from the start of the workout, so that a repeated or concurrent tick writes the same rows.
const ID_BLOCKS = 0x1_00;
const ID_SETS = 0x2_00;
const ID_PLANNED_OPS = 0x3_00;
const ID_DONE_OPS = 0x4_00;
const demoId = (startedAt: number, index: number) =>
  `${(startedAt / 1000).toString(16).padStart(8, '0')}-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;

/**
The workout in progress at `now`. It follows from the clock alone, so a reseeded database is caught up by the next tick.
*/
export const demoLiveWorkoutAt = (now: number) => {
  const startedAt = Math.floor(now / DEMO_LIVE_WORKOUT_CYCLE_MS) * DEMO_LIVE_WORKOUT_CYCLE_MS;
  return { id: demoId(startedAt, 0), startedAt };
};

const opsUntil = (startedAt: number, now: number, exerciseId: (key: string) => string): WorkoutOpDto[] => {
  const start = new Date(startedAt).toISOString();
  const ops: WorkoutOpDto[] = [];
  let setIndex = 0;
  for (const [blockIndex, { key, sets }] of PLAN.entries()) {
    const blockId = demoId(startedAt, ID_BLOCKS + blockIndex);
    ops.push({
      opId: blockId,
      at: start,
      type: 'block.upsert',
      id: blockId,
      exerciseId: exerciseId(key),
      position: blockIndex + 1,
      supersetKey: null,
      restSeconds: null,
      note: null,
    });
    for (const [position, { kind, weightKg, reps, doneAtS }] of sets.entries()) {
      const doneAt = startedAt + doneAtS * 1000;
      const done = doneAt <= now;
      const at = done ? new Date(doneAt).toISOString() : start;
      ops.push({
        opId: demoId(startedAt, (done ? ID_DONE_OPS : ID_PLANNED_OPS) + setIndex),
        at,
        type: 'set.upsert',
        id: demoId(startedAt, ID_SETS + setIndex),
        blockId,
        position: position + 1,
        kind,
        weightKg: done ? weightKg : null,
        enteredUnit: 'kg',
        reps: done ? reps : null,
        durationSeconds: null,
        distanceM: null,
        rpe: null,
        rir: null,
        failed: false,
        completedAt: done ? at : null,
        targetWeightKg: weightKg,
        targetReps: reps,
      });
      setIndex += 1;
    }
  }
  return ops;
};

/**
Checks off the sets that are due in the demo's strength workout, and replaces the workout when its time is up. The
service sends followers the same events as for a workout logged on a phone.
*/
export const syncDemoLiveWorkout = async (
  {
    database,
    liveActivityService,
    strengthService,
  }: Pick<WorkerInvocationComposition, 'database' | 'liveActivityService' | 'strengthService'>,
  now = Date.now(),
): Promise<void> => {
  const { ownerId, title } = DEMO_LIVE_WORKOUT;
  const { id, startedAt } = demoLiveWorkoutAt(now);
  const exercise = await findDemoExercises(database, [DEMO_LIVE_WORKOUT]);
  const ops = opsUntil(startedAt, now, (key) => exercise(key).id);
  try {
    await strengthService.applyOps(ownerId, id, ops);
    return;
  } catch (error) {
    if (!(error instanceof NotFoundError)) {
      throw error;
    }
  }
  try {
    const { active } = await strengthService.getActive(ownerId);
    if (active && active.workout.id !== id) {
      await strengthService.discard(ownerId, active.workout.id);
    }
    // No finished workouts are retained in the demo database, like the live ride.
    await liveActivityService.deleteOtherSessions(ownerId, id);
    await strengthService.start(ownerId, {
      id,
      name: title,
      startedAt: new Date(startedAt).toISOString(),
      timezoneOffsetMinutes: 120,
    });
  } catch (error) {
    // Another tick replaced the workout in the meantime.
    if (!isUniqueViolation(error) && !(error instanceof ConflictError) && !(error instanceof NotFoundError)) {
      throw error;
    }
  }
  await strengthService.applyOps(ownerId, id, ops);
};
