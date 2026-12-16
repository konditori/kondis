import {
  addToBests,
  detectWorkoutRecords,
  emptyBests,
  summarizeWorkout,
  type DetectedRecord,
  type E1rmFormula,
  type ExerciseBests,
  type RecordSet,
  type SetKind,
} from 'src/strength/calc';
import type { LiveStrengthProgress, ProgressMark, StoredWorkoutSummary, WeightUnit } from 'src/strength/types';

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
    workingSets: summary.workingSets,
    reps: summary.reps,
    volumeKg: summary.volumeKg,
    recordCount,
    topSets: summary.topSets.map((top) => ({ ...top, exerciseName: exerciseNames.get(top.exerciseId) ?? '' })),
  };
};

/**
What followers see. Warm-ups are left out of the marks: they are the lifter's business.
*/
export const buildLiveProgress = <S extends SetLike>(input: {
  workout: { id: string; name: string; paused_seconds: number; paused_at: Date | string | null };
  blocks: readonly BlockLike[];
  ordered: readonly OrderedSet<S>[];
  exerciseNames: ReadonlyMap<string, string>;
  records: readonly FoundRecord<OrderedSet<S>>[];
}): LiveStrengthProgress => {
  const { workout, ordered, exerciseNames, records } = input;
  const recordSetIds = new Set(records.map(({ set }) => set.id));
  const counted = ordered.filter((set) => set.kind !== 'warmup');
  const exercises: LiveStrengthProgress['exercises'] = [];
  for (const block of [...input.blocks].sort(byPosition)) {
    const marks: ProgressMark[] = counted
      .filter((set) => set.block_id === block.id)
      .map((set) => (set.completed_at === null ? 'open' : recordSetIds.has(set.id) ? 'record' : 'done'));
    const exerciseName = exerciseNames.get(block.exercise_id) ?? '';
    const previous = exercises.at(-1);
    // Two blocks of the same exercise in a row read as one line on the card.
    if (previous && previous.exerciseId === block.exercise_id) {
      previous.marks.push(...marks);
    } else {
      exercises.push({ exerciseId: block.exercise_id, exerciseName, marks });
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
  return {
    workoutId: workout.id,
    workoutName: workout.name,
    pausedSeconds: workout.paused_seconds,
    pausedAt: workout.paused_at ? new Date(workout.paused_at).toISOString() : null,
    lastSet: last
      ? {
          exerciseName: exerciseNames.get(last.exerciseId) ?? '',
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
    records: records.map(({ exerciseId, record }) => ({
      exerciseName: exerciseNames.get(exerciseId) ?? '',
      kind: record.kind,
      value: record.value,
    })),
  };
};
