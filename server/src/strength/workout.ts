import {
  addToBests,
  countsForRecords,
  detectWorkoutRecords,
  emptyBests,
  summarizeWorkout,
  type DetectedRecord,
  type E1rmFormula,
  type ExerciseBests,
  type RecordSet,
  type SetKind,
} from 'src/strength/calc';
import type {
  ExerciseEquipment,
  LiveStrengthProgress,
  ProgressMark,
  StoredWorkoutSummary,
  WeightUnit,
} from 'src/strength/types';

/**
The fields of a block and a set the calculations need. Rows from the database fit these shapes.
*/
export type BlockLike = { id: string; exercise_id: string; position: number };
export type SetLike = {
  id: string;
  block_id: string;
  position: number;
  kind: SetKind;
  weight_kg: number | null;
  /**
  The unit the weight was typed in; kg when left out.
  */
  entered_unit?: WeightUnit;
  reps: number | null;
  failed: boolean;
  completed_at: Date | string | null;
};

export type OrderedSet<S extends SetLike> = S & { exerciseId: string; blockIndex: number };

const byPosition = (a: { position: number; id: string }, b: { position: number; id: string }) =>
  a.position - b.position || a.id.localeCompare(b.id);

/**
Sets in the order a lifter sees them: block by block, top to bottom. Orphans are dropped.
*/
export const orderSets = <S extends SetLike>(blocks: readonly BlockLike[], sets: readonly S[]): OrderedSet<S>[] => {
  const ordered = [...blocks].sort(byPosition);
  const index = new Map(ordered.map((block, position) => [block.id, { block, position }]));
  return sets
    .flatMap((set) => {
      const found = index.get(set.block_id);
      return found ? [{ ...set, exerciseId: found.block.exercise_id, blockIndex: found.position }] : [];
    })
    .sort((a, b) => a.blockIndex - b.blockIndex || byPosition(a, b));
};

export const toRecordSet = (set: SetLike): RecordSet => ({
  weightKg: set.weight_kg,
  reps: set.reps,
  kind: set.kind,
  failed: set.failed,
  completed: set.completed_at !== null,
});

/**
The exercises whose records an edit of a workout can change: those where the sets that count for records, or the order
they were lifted in, are not the same before and after, and those of the sets it wrote. A set that was deleted and sent
again in one edit is the same as before, but its records are gone.
*/
export const changedLifts = (
  before: { blocks: readonly BlockLike[]; sets: readonly SetLike[] },
  after: { blocks: readonly BlockLike[]; sets: readonly SetLike[] },
  written: ReadonlySet<string>,
): string[] => {
  const lifted = ({ blocks, sets }: typeof before) =>
    Map.groupBy(
      orderSets(blocks, sets).filter((set) => countsForRecords(toRecordSet(set))),
      (set) => set.exerciseId,
    );
  const old = lifted(before);
  const edited = lifted(after);
  const key = (sets: readonly SetLike[] = []) =>
    JSON.stringify(sets.map((set) => [set.id, set.weight_kg, set.reps, set.completed_at]));
  return [...new Set([...old.keys(), ...edited.keys()])].filter(
    (id) => old.get(id)?.some((set) => written.has(set.id)) || key(old.get(id)) !== key(edited.get(id)),
  );
};

/**
Folds earlier sets into bests per exercise.
*/
export const buildBests = (
  history: readonly (RecordSet & { exerciseId: string })[],
  formula: E1rmFormula,
): Map<string, ExerciseBests> => {
  const bests = new Map<string, ExerciseBests>();
  for (const set of history) {
    bests.set(set.exerciseId, addToBests(bests.get(set.exerciseId) ?? emptyBests(), set, formula));
  }
  return bests;
};

export type FoundRecord<S> = { set: S; exerciseId: string; record: DetectedRecord };

/**
Records the workout's sets set against earlier workouts, walking each exercise in order.
*/
export const findWorkoutRecords = <S extends SetLike>(
  ordered: readonly OrderedSet<S>[],
  bests: ReadonlyMap<string, ExerciseBests>,
  formula: E1rmFormula,
): FoundRecord<OrderedSet<S>>[] => {
  const byExercise = new Map<string, OrderedSet<S>[]>();
  for (const set of ordered) {
    byExercise.set(set.exerciseId, [...(byExercise.get(set.exerciseId) ?? []), set]);
  }
  const found: FoundRecord<OrderedSet<S>>[] = [];
  for (const [exerciseId, sets] of byExercise) {
    const recordSets = sets.map((set) => Object.assign(toRecordSet(set), { source: set }));
    const { records } = detectWorkoutRecords(bests.get(exerciseId) ?? emptyBests(), recordSets, formula);
    for (const { set, records: setRecords } of records) {
      for (const record of setRecords) {
        found.push({ set: set.source, exerciseId, record });
      }
    }
  }
  return found.sort(
    (a, b) => ordered.indexOf(a.set) - ordered.indexOf(b.set) || a.record.kind.localeCompare(b.record.kind),
  );
};

/**
Seconds on the clock, with paused time taken out.
*/
export const activeSeconds = (
  startedAt: Date | string,
  until: Date | string,
  pausedSeconds: number,
  pausedAt: Date | string | null,
): number => {
  const end = pausedAt ? new Date(pausedAt).getTime() : new Date(until).getTime();
  return Math.max(0, Math.round((end - new Date(startedAt).getTime()) / 1000) - pausedSeconds);
};

export const buildSummary = <S extends SetLike>(
  ordered: readonly OrderedSet<S>[],
  exerciseNames: ReadonlyMap<string, string>,
  durationSeconds: number,
  recordCount: number,
): StoredWorkoutSummary => {
  const summary = summarizeWorkout(ordered.map((set) => ({ ...toRecordSet(set), exerciseId: set.exerciseId })));
  return {
    durationSeconds,
    exerciseCount: new Set(ordered.filter((set) => set.completed_at !== null).map((set) => set.exerciseId)).size,
    setCount: summary.setCount,
    workingSets: summary.workingSets,
    reps: summary.reps,
    volumeKg: summary.volumeKg,
    recordCount,
    topSets: summary.topSets.map((top) => ({ ...top, exerciseName: exerciseNames.get(top.exerciseId) ?? '' })),
  };
};

/**
An exercise as followers see it: its name and what loads it. The bar is null for anything but a barbell lift.
*/
export type LiveExercise = { name: string; equipment: ExerciseEquipment; barKg: number | null };

/**
Each lift with a set done, in the order of the workout. Its sets are those that counted or, for a lift only warmed up
or failed so far, every set done, as in the summary of a finished workout.
*/
const liftsDone = <S extends SetLike>(
  completed: readonly OrderedSet<S>[],
  exercises: ReadonlyMap<string, LiveExercise>,
): NonNullable<LiveStrengthProgress['lifts']> => {
  const byExercise = new Map<string, OrderedSet<S>[]>();
  for (const set of completed) {
    if (set.reps !== null && set.reps > 0) {
      byExercise.set(set.exerciseId, [...(byExercise.get(set.exerciseId) ?? []), set]);
    }
  }
  return [...byExercise].map(([exerciseId, sets]) => {
    const counted = sets.filter((set) => set.kind !== 'warmup' && !set.failed);
    const exercise = exercises.get(exerciseId);
    return {
      exerciseId,
      exerciseName: exercise?.name ?? '',
      equipment: exercise?.equipment ?? 'other',
      barKg: exercise?.barKg ?? null,
      sets: (counted.length > 0 ? counted : sets).map((set) => ({ weightKg: set.weight_kg, reps: set.reps! })),
    };
  });
};

/**
What followers see. Warm-ups are left out of the marks: they are the lifter's business.
*/
export const buildLiveProgress = <S extends SetLike>(input: {
  workout: { id: string; name: string; paused_seconds: number; paused_at: Date | string | null };
  blocks: readonly BlockLike[];
  ordered: readonly OrderedSet<S>[];
  exercises: ReadonlyMap<string, LiveExercise>;
  records: readonly FoundRecord<OrderedSet<S>>[];
}): LiveStrengthProgress => {
  const { workout, ordered, records } = input;
  const exerciseName = (id: string) => input.exercises.get(id)?.name ?? '';
  const recordSetIds = new Set(records.map(({ set }) => set.id));
  const counted = ordered.filter((set) => set.kind !== 'warmup');
  const exercises: LiveStrengthProgress['exercises'] = [];
  for (const block of [...input.blocks].sort(byPosition)) {
    const marks: ProgressMark[] = counted
      .filter((set) => set.block_id === block.id)
      .map((set) => (set.completed_at === null ? 'open' : recordSetIds.has(set.id) ? 'record' : 'done'));
    const previous = exercises.at(-1);
    // Two blocks of the same exercise in a row read as one line on the card.
    if (previous && previous.exerciseId === block.exercise_id) {
      previous.marks.push(...marks);
    } else {
      exercises.push({ exerciseId: block.exercise_id, exerciseName: exerciseName(block.exercise_id), marks });
    }
  }
  const completed = ordered.filter((set) => set.completed_at !== null);
  let last: OrderedSet<S> | undefined;
  for (const set of completed) {
    if (!last || new Date(set.completed_at!).getTime() >= new Date(last.completed_at!).getTime()) {
      last = set;
    }
  }
  const summary = summarizeWorkout(ordered.map((set) => ({ ...toRecordSet(set), exerciseId: set.exerciseId })));
  const units = new Set(completed.filter((set) => (set.weight_kg ?? 0) > 0).map((set) => set.entered_unit ?? 'kg'));
  const [weightUnit] = units;
  return {
    workoutId: workout.id,
    workoutName: workout.name,
    pausedSeconds: workout.paused_seconds,
    pausedAt: workout.paused_at ? new Date(workout.paused_at).toISOString() : null,
    lastSet: last
      ? {
          exerciseName: exerciseName(last.exerciseId),
          weightKg: last.weight_kg,
          enteredUnit: last.entered_unit ?? 'kg',
          reps: last.reps,
          kind: last.kind,
        }
      : null,
    setsDone: counted.filter((set) => set.completed_at !== null).length,
    setsPlanned: counted.length,
    volumeKg: summary.volumeKg,
    exercises,
    lifts: liftsDone(completed, input.exercises),
    ...(units.size === 1 && { weightUnit }),
    records: records.map(({ set, exerciseId, record }) => ({
      exerciseId,
      exerciseName: exerciseName(exerciseId),
      kind: record.kind,
      value: record.value,
      previousValue: record.previousValue,
      weightKg: set.weight_kg ?? 0,
      reps: set.reps ?? 0,
    })),
  };
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TITLED_EXERCISES = 3;
// Clients send the name back on finish, where it may be at most this long.
const WORKOUT_NAME_MAX = 100;

const partOfDay = (hour: number) =>
  hour < 5 ? 'Night' : hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : hour < 22 ? 'Evening' : 'Night';

const localStart = (startedAt: Date | string, timezoneOffsetMinutes: number | null) =>
  new Date(new Date(startedAt).getTime() + (timezoneOffsetMinutes ?? 0) * 60_000);

/**
"Wednesday Evening: Squat, Bench press, Deadlift", in the lifter's own time zone. The first three
lifts that fit name the workout, and "etc." stands for the rest.
*/
export const defaultWorkoutName = (
  startedAt: Date | string,
  timezoneOffsetMinutes: number | null,
  exerciseNames: readonly string[] = [],
) => {
  const local = localStart(startedAt, timezoneOffsetMinutes);
  const day = `${WEEKDAYS[local.getUTCDay()]} ${partOfDay(local.getUTCHours())}`;
  const titled = (count: number) =>
    `${day}: ${exerciseNames.slice(0, count).join(', ')}${count < exerciseNames.length ? ' etc.' : ''}`;
  let count = Math.min(TITLED_EXERCISES, exerciseNames.length);
  while (count > 0 && titled(count).length > WORKOUT_NAME_MAX) {
    count--;
  }
  return count === 0 ? day : titled(count);
};

/**
Whether the workout still carries the name Kondis gave it for these lifts, so it may follow them. The
older "Evening workout" form counts too, for workouts started before names had weekdays.
*/
export const isDefaultName = (
  name: string,
  workout: { started_at: Date | string; timezone_offset_minutes: number | null },
  exerciseNames: readonly string[],
) =>
  name === defaultWorkoutName(workout.started_at, workout.timezone_offset_minutes, exerciseNames) ||
  name === `${partOfDay(localStart(workout.started_at, workout.timezone_offset_minutes).getUTCHours())} workout`;

/**
The workout's exercises in the order it does them, each once.
*/
export const exerciseOrder = (blocks: readonly Pick<BlockLike, 'exercise_id'>[]) => [
  ...new Set(blocks.map((block) => block.exercise_id)),
];
