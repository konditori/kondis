import { z } from 'zod';

import {
  EffortScaleSchema,
  ExerciseCategorySchema,
  ExerciseEquipmentSchema,
  ExerciseMeasureSchema,
  RoutinePlanSchema,
  SetKindSchema,
  StrengthPreferencesUpdateSchema,
  WarmupStepSchema,
  WeightUnitSchema,
} from 'src/dtos/strength.dto';

/**
The strength training of a Kondis takeout (strength/ in src/export/user-takeout.ts), as the takeout import stages it
for the strength import job: workouts.jsonl as text, the other files as they were parsed.
*/
export type StagedStrengthTakeout = {
  workouts: string | null;
  exercises: unknown;
  routines: unknown;
  preferences: unknown;
};

const datetime = z.string().datetime({ offset: true });
const number = z.number().finite().nullable().default(null);
const integer = z.number().int().nullable().default(null);

// Apps place a set or an exercise between two others by giving it a position between theirs, such as 1.5.
const SetSchema = z.object({
  position: z.number(),
  kind: SetKindSchema,
  weight_kg: number,
  entered_unit: WeightUnitSchema.catch('kg'),
  reps: integer,
  duration_s: integer,
  distance_m: number,
  rpe: number,
  rir: integer,
  failed: z.boolean().default(false),
  max_reps: z.boolean().default(false),
  note: z.string().max(2000).nullable().default(null),
  completed_at: datetime.nullable().default(null),
  target_weight_kg: number,
  target_reps: integer,
  target_rpe: number,
});

const BlockSchema = z.object({
  position: z.number(),
  exercise_id: z.string(),
  exercise_key: z.string().nullable().default(null),
  exercise_name: z.string().min(1).max(200),
  superset_key: z.string().nullable().default(null),
  rest_s: integer,
  note: z.string().max(2000).nullable().default(null),
  sets: z.array(SetSchema).max(200),
});

export const TakeoutWorkoutSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200),
  status: z.string(),
  started_at: datetime,
  ended_at: datetime.nullable().default(null),
  timezone_offset_minutes: integer,
  paused_s: z.number().int().min(0).default(0),
  routine_id: z.string().nullable().default(null),
  bodyweight_kg: number,
  feeling: integer,
  sleep: integer,
  stress: integer,
  calories_kcal: integer,
  notes: z.string().max(10_000).nullable().default(null),
  location: z
    .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
    .nullable()
    .default(null),
  exercises: z.array(BlockSchema).max(100),
});
export type TakeoutWorkout = z.output<typeof TakeoutWorkoutSchema>;

export const TakeoutExerciseSchema = z.object({
  id: z.string(),
  custom: z.boolean(),
  key: z.string().nullable().default(null),
  name: z.string().trim().min(1).max(200),
  equipment: ExerciseEquipmentSchema,
  measure: ExerciseMeasureSchema,
  category: ExerciseCategorySchema,
  unilateral: z.boolean().default(false),
  archived_at: datetime.nullable().default(null),
});
export type TakeoutExercise = z.output<typeof TakeoutExerciseSchema>;

export const TakeoutRoutineSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(100),
  notes: z.string().max(2000).nullable().default(null),
  position: z.number().default(0),
  plan: RoutinePlanSchema,
  last_used_at: datetime.nullable().default(null),
});
export type TakeoutRoutine = z.output<typeof TakeoutRoutineSchema>;

const ExercisePreferenceSchema = z.object({
  exercise_id: z.string(),
  rest_s: integer,
  increment_kg: number,
  bar_kg: number,
  effort: EffortScaleSchema.optional(),
  warmup_scheme: z.array(WarmupStepSchema).max(10).nullable().default(null),
  sticky_note: z.string().max(500).nullable().default(null),
});
export type TakeoutExercisePreference = z.output<typeof ExercisePreferenceSchema>;

const GeneralPreferenceSchema = z
  .object({
    default_rest_s: z.unknown(),
    rest_timer: z.unknown(),
    auto_start_rest: z.unknown(),
    gyms: z.unknown(),
    share_live: z.unknown(),
    keep_screen_on: z.unknown(),
    e1rm_formula: z.unknown(),
  })
  .partial();

// The takeout's names for the settings, by the name the settings update takes.
const GENERAL_FIELDS = {
  defaultRestSeconds: 'default_rest_s',
  restTimer: 'rest_timer',
  autoStartRest: 'auto_start_rest',
  gyms: 'gyms',
  shareLive: 'share_live',
  keepScreenOn: 'keep_screen_on',
  e1rmFormula: 'e1rm_formula',
} as const satisfies Partial<Record<keyof z.output<typeof StrengthPreferencesUpdateSchema>, string>>;

/**
Each setting on its own, so one the server no longer accepts leaves the others. Gyms are stored as an empty list
until the lifter changes them, which the update reads as no gyms at all, so an empty list is left out.
*/
const generalPreferences = (
  general: z.output<typeof GeneralPreferenceSchema>,
): z.output<typeof StrengthPreferencesUpdateSchema> | undefined => {
  const values: Record<string, unknown> = {};
  for (const [field, name] of Object.entries(GENERAL_FIELDS)) {
    const value = general[name];
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
      continue;
    }
    const parsed = StrengthPreferencesUpdateSchema.shape[field as keyof typeof GENERAL_FIELDS].safeParse(value);
    if (parsed.success) {
      values[field] = parsed.data;
    }
  }
  return Object.keys(values).length > 0 ? (values as z.output<typeof StrengthPreferencesUpdateSchema>) : undefined;
};

export type ParsedStrengthTakeout = {
  workouts: TakeoutWorkout[];
  exercises: TakeoutExercise[];
  routines: TakeoutRoutine[];
  general: z.output<typeof StrengthPreferencesUpdateSchema> | null;
  exercisePreferences: TakeoutExercisePreference[];
  // Rows that could not be read, skipped rather than failing the rest.
  invalid: number;
};

const parseEach = <T extends z.ZodType>(schema: T, values: unknown, count: { invalid: number }): z.output<T>[] => {
  if (!Array.isArray(values)) {
    return [];
  }
  return values.flatMap((value) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      count.invalid += 1;
      return [];
    }
    return [parsed.data as z.output<T>];
  });
};

export function parseStrengthTakeout(staged: StagedStrengthTakeout): ParsedStrengthTakeout {
  const count = { invalid: 0 };
  const lines = (staged.workouts ?? '').split('\n').filter((line) => line.trim());
  const workouts = parseEach(
    TakeoutWorkoutSchema,
    lines.map((line) => {
      try {
        return JSON.parse(line) as unknown;
      } catch {
        return;
      }
    }),
    count,
  );
  const preferences = z
    .object({ general: GeneralPreferenceSchema.nullable().catch(null), exercises: z.array(z.unknown()).catch([]) })
    .catch({ general: null, exercises: [] })
    .parse(staged.preferences ?? {});
  const general = preferences.general && generalPreferences(preferences.general);
  return {
    workouts,
    exercises: parseEach(TakeoutExerciseSchema, staged.exercises, count),
    routines: parseEach(TakeoutRoutineSchema, staged.routines, count),
    general: general || null,
    exercisePreferences: parseEach(ExercisePreferenceSchema, preferences.exercises, count),
    invalid: count.invalid,
  };
}
