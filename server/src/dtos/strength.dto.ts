import { z } from '@hono/zod-openapi';

import { GeoPointSchema } from 'src/dtos/geo.dto';
import { SocialUserSchema } from 'src/dtos/social.dto';
import {
  EFFORT_SCALES,
  EXERCISE_CATEGORIES,
  EXERCISE_EQUIPMENT,
  EXERCISE_MEASURES,
  RECORD_KINDS,
  SET_KINDS,
  STRENGTH_WORKOUT_STATUSES,
  WEIGHT_UNITS,
} from 'src/strength/types';

const weightKg = z.number().nonnegative().max(2000);
const restSeconds = z.number().int().min(0).max(3600);
const datetime = z.string().datetime({ offset: true });

export const ExerciseEquipmentSchema = z.enum(EXERCISE_EQUIPMENT);
export const ExerciseMeasureSchema = z.enum(EXERCISE_MEASURES);
export const ExerciseCategorySchema = z.enum(EXERCISE_CATEGORIES);
export const EffortScaleSchema = z.enum(EFFORT_SCALES);
export const WeightUnitSchema = z.enum(WEIGHT_UNITS);
export const SetKindSchema = z.enum(SET_KINDS).meta({ id: 'StrengthSetKind' });
export const RecordKindSchema = z.enum(RECORD_KINDS);
export const StrengthWorkoutStatusSchema = z.enum(STRENGTH_WORKOUT_STATUSES);

export const WarmupStepSchema = z.object({
  percent: z.number().min(0).max(100),
  reps: z.number().int().min(1).max(100),
});
export const PlateStockSchema = z.object({
  weightKg: z.number().positive().max(100),
  count: z.number().int().min(0).max(100),
});

export const GymUnitSchema = z.enum(['kg', 'lb']);
export const GymPlateSchema = z.object({
  weight: z.number().positive().max(250).describe("In the gym's unit"),
  count: z.number().int().min(0).max(99).nullable().describe('How many the gym has in all; null for no limit'),
  color: z
    .string()
    .regex(/^#[\da-f]{6}$/i)
    .nullable()
    .describe('A colour the lifter picked; null for the usual colour of the weight'),
});
export const GymSchema = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(60).nullable().describe("Null shows the app's own name for the unit"),
    unit: GymUnitSchema,
    active: z.boolean().describe('The gym the calculator loads sets in this unit from; one per unit'),
    bars: z.array(z.number().positive().max(100)).min(1).max(12),
    bar: z.number().positive().max(100).describe('The bar the calculator starts on'),
    plates: z.array(GymPlateSchema).max(20),
    collar: z.number().min(0).max(25).describe('One collar'),
    collarOn: z.boolean(),
  })
  .describe("A gym's bars, plates and collar for the plate calculator, all in its unit");

export const ExercisePreferenceSchema = z.object({
  restSeconds: restSeconds.nullable(),
  incrementKg: z.number().positive().max(100).nullable(),
  barKg: weightKg.nullable(),
  effort: EffortScaleSchema,
  warmupScheme: z.array(WarmupStepSchema).max(10).nullable(),
  stickyNote: z.string().max(500).nullable(),
});
export const ExercisePreferenceUpdateSchema = ExercisePreferenceSchema.partial();

export const ExerciseSchema = z.object({
  id: z.uuid(),
  key: z.string().nullable().describe('Stable key of a built-in exercise; null for your own'),
  name: z.string(),
  equipment: ExerciseEquipmentSchema,
  measure: ExerciseMeasureSchema,
  category: ExerciseCategorySchema,
  unilateral: z.boolean(),
  custom: z.boolean(),
  archived: z.boolean(),
  useCount: z.number().int().nonnegative().describe('How many of your finished workouts include it'),
  preference: ExercisePreferenceSchema.nullable(),
});
export const ExerciseListSchema = z.array(ExerciseSchema);
export const ExerciseListQuerySchema = z.object({ q: z.string().max(100).optional() });

export const ExerciseCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  equipment: ExerciseEquipmentSchema,
  measure: ExerciseMeasureSchema,
  category: ExerciseCategorySchema,
  unilateral: z.boolean().default(false),
});
export const ExerciseUpdateSchema = ExerciseCreateSchema.partial().extend({ archived: z.boolean().optional() });

export const StrengthPreferencesSchema = z.object({
  defaultRestSeconds: restSeconds,
  restTimer: z.boolean().describe('Show the rest timer. Off by default'),
  autoStartRest: z.boolean().describe('Start the rest timer when a working set is marked done'),
  barKg: weightKg,
  collarKg: weightKg,
  plates: z.array(PlateStockSchema).max(20).describe('The active kilo gym, for clients that know no gyms'),
  gyms: z.array(GymSchema).min(2).max(20).describe('At least one gym in each unit, one of them active'),
  e1rmFormula: z.enum(['epley', 'brzycki']),
  shareLive: z.boolean().describe('Show workouts in progress to followers'),
  keepScreenOn: z.boolean(),
});
export const StrengthPreferencesUpdateSchema = StrengthPreferencesSchema.partial();

export const StrengthSetSchema = z.object({
  id: z.uuid(),
  position: z.number(),
  kind: SetKindSchema,
  weightKg: weightKg.nullable(),
  enteredUnit: WeightUnitSchema,
  reps: z.number().int().min(0).max(1000).nullable(),
  durationSeconds: z.number().int().nonnegative().nullable(),
  distanceM: z.number().nonnegative().nullable(),
  rpe: z.number().min(1).max(10).nullable(),
  rir: z.number().int().min(0).max(10).nullable(),
  failed: z.boolean(),
  maxReps: z.boolean().describe('Taken to as many reps as the lifter could do'),
  note: z.string().max(1000).nullable().optional(),
  completedAt: datetime.nullable().describe('When the set was checked off; null while open'),
  targetWeightKg: weightKg.nullable(),
  targetReps: z.number().int().min(0).max(1000).nullable(),
  targetRpe: z.number().min(1).max(10).nullable().describe('The RPE a routine or an earlier session asked for'),
});

export const StrengthBlockSchema = z.object({
  id: z.uuid(),
  position: z.number(),
  exerciseId: z.uuid(),
  supersetKey: z.uuid().nullable(),
  restSeconds: restSeconds.nullable(),
  note: z.string().max(1000).nullable(),
  sets: z.array(StrengthSetSchema),
});

export const WorkoutRecordSchema = z.object({
  setId: z.uuid(),
  exerciseId: z.uuid(),
  kind: RecordKindSchema,
  value: z.number(),
  previousValue: z.number().nullable(),
  weightKg: z.number(),
  reps: z.number().int(),
});

export const WorkoutSummarySchema = z.object({
  durationSeconds: z.number().int().nonnegative(),
  exerciseCount: z.number().int().nonnegative(),
  setCount: z.number().int().nonnegative().describe('Every set checked off, warm-ups and failed sets included'),
  workingSets: z
    .number()
    .int()
    .nonnegative()
    .describe('Sets past the warm-up with reps done, failed ones included. Clients before setCount show this'),
  reps: z.number().int().nonnegative().describe('Reps over every set checked off, warm-ups and failed sets included'),
  volumeKg: z
    .number()
    .nonnegative()
    .describe('Weight times reps over every set checked off, warm-ups and failed sets included'),
  recordCount: z.number().int().nonnegative(),
  topSets: z.array(
    z.object({ exerciseId: z.uuid(), exerciseName: z.string(), weightKg: z.number(), reps: z.number().int() }),
  ),
});

const checkIn = z.number().int().min(1).max(5).nullable();
const checkInFields = {
  sleep: checkIn.describe("Last night's sleep, 1 poor to 5 good"),
  calories: checkIn.describe('Calories over the last day, 1 deficit, 3 balance, 5 surplus'),
  stress: checkIn.describe('Stress in life right now, 1 stressful to 5 relaxed'),
};

export const StrengthWorkoutSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: StrengthWorkoutStatusSchema,
  startedAt: datetime,
  endedAt: datetime.nullable(),
  pausedAt: datetime.nullable(),
  pausedSeconds: z.number().int().nonnegative(),
  restStartedAt: datetime.nullable(),
  restEndsAt: datetime.nullable().describe('Clients count the rest timer down to this time'),
  routineId: z.uuid().nullable(),
  liveActivityId: z.uuid().nullable(),
  activityId: z.uuid().nullable(),
  bodyweightKg: z.number().positive().nullable(),
  feeling: z.number().int().min(1).max(5).nullable(),
  ...checkInFields,
  notes: z.string().nullable(),
  timezoneOffsetMinutes: z.number().int().nullable(),
  location: GeoPointSchema.nullable().describe('Where the workout is done, or null until a client sends it'),
  revision: z.number().int().nonnegative(),
  summary: WorkoutSummarySchema.nullable(),
  blocks: z.array(StrengthBlockSchema),
  records: z.array(WorkoutRecordSchema),
});

export const ExerciseBestsSchema = z.object({
  exerciseId: z.uuid(),
  e1rm: z.number().nullable(),
  heaviestKg: z.number().nullable(),
  repsByWeight: z.array(z.object({ weightKg: z.number(), reps: z.number().int() })),
});

export const PreviousSessionSchema = z.object({
  exerciseId: z.uuid(),
  workoutId: z.uuid(),
  startedAt: datetime,
  sets: z.array(
    StrengthSetSchema.pick({
      kind: true,
      weightKg: true,
      enteredUnit: true,
      reps: true,
      durationSeconds: true,
      distanceM: true,
      rpe: true,
      rir: true,
      failed: true,
    }),
  ),
});

export const WorkoutContextSchema = z.object({
  exercises: z.array(ExerciseSchema).describe('Every exercise the workout uses'),
  previous: z.array(PreviousSessionSchema).describe('The last finished session of each exercise'),
  bests: z.array(ExerciseBestsSchema).describe('Bests from earlier workouts, for flagging records as sets are checked'),
  preferences: StrengthPreferencesSchema,
});
export const WorkoutWithContextSchema = z.object({ workout: StrengthWorkoutSchema, context: WorkoutContextSchema });
export const ExerciseContextSchema = z.object({
  exercise: ExerciseSchema,
  previous: PreviousSessionSchema.nullable(),
  bests: ExerciseBestsSchema,
});

export const WorkoutCreateSchema = z.object({
  id: z.uuid().describe('Chosen by the client so a retried start returns the same workout'),
  name: z.string().trim().min(1).max(100).optional(),
  startedAt: datetime,
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).nullable().default(null),
  routineId: z.uuid().optional().describe('Start from this routine'),
  repeatWorkoutId: z.uuid().optional().describe('Start with the exercises and sets of a past workout'),
});

const opBase = { opId: z.uuid(), at: datetime.describe('When the edit happened on the client') };
const workoutUpdateOp = z.object({
  ...opBase,
  type: z.literal('workout.update'),
  name: z.string().trim().min(1).max(100).optional(),
  notes: z.string().max(4000).nullable().optional(),
  bodyweightKg: z.number().positive().max(500).nullable().optional(),
  location: GeoPointSchema.nullable()
    .optional()
    .describe('Where the workout is done; null clears it; left out keeps it'),
  paused: z.boolean().optional().describe('true pauses the clock at `at`, false resumes it'),
  rest: z
    .object({ startedAt: datetime, endsAt: datetime })
    .nullable()
    .optional()
    .describe('Start or change the rest timer; null clears it'),
});
const blockUpsertOp = z.object({
  ...opBase,
  type: z.literal('block.upsert'),
  id: z.uuid(),
  exerciseId: z.uuid(),
  position: z.number(),
  supersetKey: z.uuid().nullable().default(null),
  restSeconds: restSeconds.nullable().default(null),
  note: z.string().max(1000).nullable().default(null),
});
const blockDeleteOp = z.object({ ...opBase, type: z.literal('block.delete'), id: z.uuid() });
const setUpsertOp = z.object({
  ...opBase,
  type: z.literal('set.upsert'),
  ...StrengthSetSchema.shape,
  blockId: z.uuid(),
  enteredUnit: WeightUnitSchema.default('kg'),
  weightKg: weightKg.nullable().default(null),
  reps: z.number().int().min(0).max(1000).nullable().default(null),
  durationSeconds: z.number().int().nonnegative().nullable().default(null),
  distanceM: z.number().nonnegative().nullable().default(null),
  rpe: z.number().min(1).max(10).nullable().default(null),
  rir: z.number().int().min(0).max(10).nullable().default(null),
  failed: z.boolean().default(false),
  maxReps: z.boolean().optional().describe('Left out, the set keeps its value'),
  note: z.string().max(1000).nullable().optional(),
  completedAt: datetime.nullable().default(null),
  targetWeightKg: weightKg.nullable().default(null),
  targetReps: z.number().int().min(0).max(1000).nullable().default(null),
  targetRpe: z.number().min(1).max(10).nullable().optional().describe('Left out, the set keeps its value'),
});
const setDeleteOp = z.object({ ...opBase, type: z.literal('set.delete'), id: z.uuid() });

export const WorkoutOpSchema = z
  .discriminatedUnion('type', [workoutUpdateOp, blockUpsertOp, blockDeleteOp, setUpsertOp, setDeleteOp])
  .openapi('StrengthWorkoutOp');
export const WorkoutOpsSchema = z.object({ ops: z.array(WorkoutOpSchema).min(1).max(200) });
export const WorkoutEditSchema = z.object({
  revision: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(100),
  notes: z.string().max(4000).nullable(),
  ops: z.array(WorkoutOpSchema).max(1000),
});
export const WorkoutOpsResultSchema = z.object({
  revision: z.number().int().nonnegative(),
  applied: z.array(z.uuid()).describe('Op ids applied by this request. Ops seen before are skipped'),
});

export const WorkoutFinishSchema = z.object({
  endedAt: datetime,
  name: z.string().trim().min(1).max(100).optional(),
  notes: z.string().max(4000).nullable().optional(),
  feeling: z.number().int().min(1).max(5).nullable().optional(),
  sleep: checkInFields.sleep.optional(),
  calories: checkInFields.calories.optional(),
  stress: checkInFields.stress.optional(),
});

export const WorkoutListItemSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  startedAt: datetime,
  activityId: z.uuid().nullable(),
  summary: WorkoutSummarySchema.nullable(),
});
export const WorkoutListSchema = z.object({
  workouts: z.array(WorkoutListItemSchema),
  nextCursor: z.string().nullable(),
});
export const WorkoutListQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const ExerciseLiftSchema = z.object({
  weightKg: z.number(),
  reps: z.number().int(),
  workoutId: z.uuid(),
  activityId: z.uuid().nullable(),
  achievedAt: datetime,
});

export const ExerciseDetailSchema = z.object({
  exercise: ExerciseSchema,
  bests: ExerciseBestsSchema,
  records: z.array(WorkoutRecordSchema.extend({ workoutId: z.uuid(), achievedAt: datetime })),
  sessions: z
    .array(
      PreviousSessionSchema.extend({
        workoutName: z.string(),
        activityId: z.uuid().nullable(),
        records: z
          .array(RecordKindSchema)
          .describe('Records the session beat. The first time an exercise is done sets none'),
      }),
    )
    .describe('Every finished session, newest first'),
  e1rmSeries: z.array(
    z.object({
      workoutId: z.uuid(),
      activityId: z.uuid().nullable(),
      startedAt: datetime,
      e1rm: z.number(),
      weightKg: z.number().describe('Weight of the set the estimate came from'),
      reps: z.number().int(),
    }),
  ),
  heaviest: ExerciseLiftSchema.nullable().describe('Heaviest weight lifted, with the most reps done at it'),
  bestE1rm: ExerciseLiftSchema.extend({ e1rm: z.number() })
    .nullable()
    .describe('Best estimated one-rep max and the set it came from'),
  repMaxes: ExerciseLiftSchema.array().describe('Heaviest weight done for each rep count up to 12, fewest reps first'),
});

const BestLiftSchema = z.object({
  value: z.number(),
  weightKg: z.number(),
  reps: z.number().int(),
  workoutId: z.uuid(),
  achievedAt: datetime,
});

export const StrengthBestsSchema = z
  .array(
    z.object({
      exercise: ExerciseSchema,
      e1rm: BestLiftSchema.nullable().describe('Best estimated one-rep max and the set it came from'),
      heaviest: BestLiftSchema.nullable().describe('Heaviest weight lifted, with the most reps done at it and when'),
      lastTrainedAt: datetime.nullable().describe('Start of the latest finished workout with the lift'),
    }),
  )
  .describe('Lifts trained most lately first: each workout counts half as much every 90 days');
export type StrengthBestsDto = z.output<typeof StrengthBestsSchema>;

export const RoutinePlanSchema = z.object({
  blocks: z
    .array(
      z.object({
        exerciseId: z.uuid(),
        supersetKey: z.uuid().nullable().default(null),
        restSeconds: restSeconds.nullable().default(null),
        note: z.string().max(1000).nullable().default(null),
        sets: z
          .array(
            z.object({
              kind: SetKindSchema,
              targetReps: z.number().int().min(0).max(1000).nullable().default(null),
              targetWeightKg: weightKg.nullable().default(null),
              targetRpe: z.number().min(1).max(10).nullable().default(null),
            }),
          )
          .max(50),
      }),
    )
    .max(50),
});
export const RoutineSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  notes: z.string().nullable(),
  position: z.number(),
  plan: RoutinePlanSchema,
  lastUsedAt: datetime.nullable(),
});
export const RoutineListSchema = z.array(RoutineSchema);
export const RoutineInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  notes: z.string().max(2000).nullable().default(null),
  position: z.number().default(0),
  plan: RoutinePlanSchema,
});

export const ProgressMarkSchema = z.enum(['open', 'done', 'record']);
export const LiveStrengthProgressSchema = z.object({
  workoutId: z.uuid(),
  workoutName: z.string(),
  pausedSeconds: z.number().int().nonnegative(),
  pausedAt: datetime.nullable(),
  lastSet: z
    .object({
      exerciseName: z.string(),
      weightKg: z.number().nullable(),
      enteredUnit: WeightUnitSchema,
      reps: z.number().int().nullable(),
      kind: SetKindSchema,
    })
    .nullable(),
  setsDone: z.number().int().nonnegative(),
  setsPlanned: z.number().int().nonnegative(),
  volumeKg: z.number().nonnegative(),
  exercises: z.array(z.object({ exerciseId: z.uuid(), exerciseName: z.string(), marks: z.array(ProgressMarkSchema) })),
  lifts: z
    .array(
      z.object({
        exerciseId: z.uuid(),
        exerciseName: z.string(),
        equipment: ExerciseEquipmentSchema,
        barKg: z.number().nullable().describe('The bar the lifter loads for a barbell lift, else null'),
        sets: z
          .array(z.object({ weightKg: z.number().nullable(), reps: z.number().int() }))
          .describe(
            'Completed sets apart from warm-ups and failed sets, in the order of the workout. A lift with only warm-ups or failed sets so far gives all of them',
          ),
      }),
    )
    .optional()
    .describe('Each lift with a completed set, in the order of the workout'),
  weightUnit: WeightUnitSchema.optional().describe(
    'The unit every weighted set was entered in; left out when they differ or no set had a weight',
  ),
  records: z.array(
    z.object({
      exerciseId: z.uuid().optional(),
      exerciseName: z.string(),
      kind: RecordKindSchema,
      value: z.number(),
      previousValue: z
        .number()
        .nullable()
        .optional()
        .describe('The record it beat, or null the first time an exercise is done'),
      weightKg: z.number().optional(),
      reps: z.number().int().optional(),
    }),
  ),
});

export const LiveWorkoutViewSchema = z.object({
  athlete: SocialUserSchema,
  status: StrengthWorkoutStatusSchema,
  name: z.string(),
  startedAt: datetime,
  pausedAt: datetime.nullable(),
  pausedSeconds: z.number().int().nonnegative(),
  activityId: z.uuid().nullable().describe('Set once the workout is finished'),
  blocks: z.array(
    z.object({
      exerciseId: z.uuid(),
      exerciseName: z.string(),
      equipment: ExerciseEquipmentSchema,
      barKg: z.number().nullable().describe('The bar the lifter loads for a barbell lift; null for anything else'),
      sets: z.array(
        z.object({
          kind: SetKindSchema,
          weightKg: z.number().nullable(),
          enteredUnit: WeightUnitSchema,
          reps: z.number().int().nullable(),
          durationSeconds: z.number().int().nullable(),
          distanceM: z.number().nullable(),
          failed: z.boolean(),
          maxReps: z.boolean(),
          rpe: z.number().nullable(),
          rir: z.number().int().nullable(),
          records: z.array(RecordKindSchema),
        }),
      ),
    }),
  ),
});

export type ExerciseDto = z.output<typeof ExerciseSchema>;
export type ExercisePreferenceDto = z.output<typeof ExercisePreferenceSchema>;
export type ExerciseCreateDto = z.output<typeof ExerciseCreateSchema>;
export type ExerciseUpdateDto = z.output<typeof ExerciseUpdateSchema>;
export type ExercisePreferenceUpdateDto = z.output<typeof ExercisePreferenceUpdateSchema>;
export type StrengthPreferencesDto = z.output<typeof StrengthPreferencesSchema>;
export type StrengthPreferencesUpdateDto = z.output<typeof StrengthPreferencesUpdateSchema>;
export type StrengthSetDto = z.output<typeof StrengthSetSchema>;
export type StrengthBlockDto = z.output<typeof StrengthBlockSchema>;
export type StrengthWorkoutDto = z.output<typeof StrengthWorkoutSchema>;
export type WorkoutRecordDto = z.output<typeof WorkoutRecordSchema>;
export type ExerciseBestsDto = z.output<typeof ExerciseBestsSchema>;
export type PreviousSessionDto = z.output<typeof PreviousSessionSchema>;
export type WorkoutContextDto = z.output<typeof WorkoutContextSchema>;
export type WorkoutWithContextDto = z.output<typeof WorkoutWithContextSchema>;
export type ExerciseContextDto = z.output<typeof ExerciseContextSchema>;
export type WorkoutCreateDto = z.output<typeof WorkoutCreateSchema>;
export type WorkoutOpDto = z.output<typeof WorkoutOpSchema>;
export type WorkoutEditDto = z.output<typeof WorkoutEditSchema>;
export type WorkoutOpsDto = z.output<typeof WorkoutOpsSchema>;
export type WorkoutOpsResultDto = z.output<typeof WorkoutOpsResultSchema>;
export type WorkoutFinishDto = z.output<typeof WorkoutFinishSchema>;
export type WorkoutListDto = z.output<typeof WorkoutListSchema>;
export type WorkoutListItemDto = z.output<typeof WorkoutListItemSchema>;
export type ExerciseDetailDto = z.output<typeof ExerciseDetailSchema>;
export type RoutineDto = z.output<typeof RoutineSchema>;
export type RoutineInputDto = z.output<typeof RoutineInputSchema>;
export type LiveStrengthProgressDto = z.output<typeof LiveStrengthProgressSchema>;
export type LiveWorkoutViewDto = z.output<typeof LiveWorkoutViewSchema>;

export const ActiveWorkoutSchema = z.object({
  active: WorkoutWithContextSchema.nullable().describe('The workout in progress, if there is one'),
});
export type ActiveWorkoutDto = z.output<typeof ActiveWorkoutSchema>;
