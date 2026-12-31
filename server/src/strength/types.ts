import type { RecordKind, SetKind } from 'src/strength/calc';

export const EXERCISE_EQUIPMENT = [
  'barbell',
  'dumbbell',
  'kettlebell',
  'machine',
  'cable',
  'bodyweight',
  'other',
] as const;
export const EXERCISE_MEASURES = [
  'weight_reps',
  'bodyweight_reps',
  'reps',
  'duration',
  'weight_duration',
  'distance_duration',
] as const;
export const EXERCISE_CATEGORIES = [
  'legs',
  'chest',
  'back',
  'shoulders',
  'arms',
  'core',
  'full_body',
  'conditioning',
] as const;
export const EFFORT_SCALES = ['none', 'rpe', 'rir'] as const;
export const WEIGHT_UNITS = ['kg', 'lb'] as const;
export const STRENGTH_WORKOUT_STATUSES = ['active', 'finished', 'discarded'] as const;
export const SET_KINDS = ['warmup', 'working', 'drop'] as const satisfies readonly SetKind[];
export const RECORD_KINDS = ['e1rm', 'heaviest', 'reps_at_weight'] as const satisfies readonly RecordKind[];

export type ExerciseEquipment = (typeof EXERCISE_EQUIPMENT)[number];
export type ExerciseMeasure = (typeof EXERCISE_MEASURES)[number];
export type ExerciseCategory = (typeof EXERCISE_CATEGORIES)[number];
export type EffortScale = (typeof EFFORT_SCALES)[number];
export type WeightUnit = (typeof WEIGHT_UNITS)[number];
export type StrengthWorkoutStatus = (typeof STRENGTH_WORKOUT_STATUSES)[number];

/**
Written once when a workout finishes, so the feed never recomputes it.
*/
export type StoredWorkoutSummary = {
  durationSeconds: number;
  exerciseCount: number;
  /**
  Every set checked off, warm-ups and failed sets included.
  */
  setCount: number;
  /**
  Sets past the warm-up with reps done, failed ones included.
  */
  workingSets: number;
  /**
  Reps and the weight moved over every set checked off, warm-ups and failed sets included.
  */
  reps: number;
  volumeKg: number;
  recordCount: number;
  topSets: { exerciseId: string; exerciseName: string; weightKg: number; reps: number }[];
};

/**
A record a finished workout beat, as the activity feed shows it.
*/
export type ActivityStrengthRecord = {
  exerciseId: string;
  exerciseName: string;
  kind: RecordKind;
  value: number;
  previousValue: number;
  weightKg: number;
  reps: number;
};

/**
One lift in a finished workout, as the activity feed draws it.
*/
export type ActivityStrengthExercise = {
  exerciseId: string;
  exerciseName: string;
  equipment: ExerciseEquipment;
  /**
  The bar the lifter loads for it, for a barbell lift; null for anything else.
  */
  barKg: number | null;
  /**
  Completed sets apart from warm-ups and failed sets, in the order they were done.
  */
  sets: { weightKg: number | null; reps: number }[];
  /**
  Where the workout's heaviest set ranks among the lifter's workouts with this lift that calendar year, when
  it is in the top three and the lift was done in more than one workout that year.
  */
  yearRank: number | null;
};

export type RoutinePlanSet = {
  kind: SetKind;
  targetReps: number | null;
  targetWeightKg: number | null;
  targetRpe: number | null;
};

export type RoutinePlan = {
  blocks: {
    exerciseId: string;
    supersetKey: string | null;
    restSeconds: number | null;
    note: string | null;
    sets: RoutinePlanSet[];
  }[];
};

/**
One mark per planned working set, in the states a follower sees.
*/
export type ProgressMark = 'open' | 'done' | 'record';

/**
What followers may see of a workout in progress. Notes, targets and the rest timer stay private.
*/
export type LiveStrengthProgress = {
  workoutId: string;
  workoutName: string;
  pausedSeconds: number;
  pausedAt: string | null;
  lastSet: {
    exerciseName: string;
    weightKg: number | null;
    enteredUnit: WeightUnit;
    reps: number | null;
    kind: SetKind;
  } | null;
  setsDone: number;
  setsPlanned: number;
  volumeKg: number;
  exercises: { exerciseId: string; exerciseName: string; marks: ProgressMark[] }[];
  /**
  The lifts done so far, as the feed draws those of a finished workout. A workout stored by an older server has none
  until its next change, and the same goes for the other optional fields.
  */
  lifts?: Omit<ActivityStrengthExercise, 'yearRank'>[];
  /**
  The unit every weighted set was entered in; left out when they differ or no set had a weight.
  */
  weightUnit?: WeightUnit;
  records: (Pick<ActivityStrengthRecord, 'exerciseName' | 'kind' | 'value'> &
    Partial<Pick<ActivityStrengthRecord, 'exerciseId' | 'weightKg' | 'reps'>> & { previousValue?: number | null })[];
};

/**
Marks the placeholder upload behind a strength workout's activity, so file-based jobs leave it alone.
*/
export const STRENGTH_CHECKSUM_PREFIX = 'strength';
