import { Effect } from 'effect';

import type { Insertable } from 'kysely';
import type { LiveStrengthEvent } from 'src/contracts/realtime.repository';
import { inTransaction } from 'src/contracts/transaction.repository';

import type { NewUpload, StrengthBlock, StrengthPreference, StrengthSet, StrengthWorkout } from 'src/db/schema';
import type {
  ExerciseBestsDto,
  ExerciseContextDto,
  ExerciseCreateDto,
  ExerciseDetailDto,
  ExerciseDto,
  ExercisePreferenceUpdateDto,
  ExerciseUpdateDto,
  LiveWorkoutViewDto,
  PreviousSessionDto,
  RoutineDto,
  RoutineInputDto,
  StrengthBestsDto,
  StrengthPreferencesDto,
  StrengthPreferencesUpdateDto,
  StrengthWorkoutDto,
  WorkoutCreateDto,
  WorkoutEditDto,
  WorkoutFinishDto,
  WorkoutListDto,
  WorkoutOpDto,
  WorkoutOpsResultDto,
  WorkoutRecordDto,
  WorkoutWithContextDto,
} from 'src/dtos/strength.dto';
import { effectRepository, type EffectRepository } from 'src/effect';
import { ActivityType, JobName, JobStatus, UnitSystem } from 'src/enum';
import {
  BadRequestError,
  ConflictError,
  isDataError,
  isUniqueViolation,
  NotFoundError,
  type AppError,
} from 'src/errors';
import type { StrengthProgressRepository } from 'src/repositories/strength-progress.repository';
import type { ExerciseRow, HistorySet, StrengthRepository } from 'src/repositories/strength.repository';
import type { StrengthWorkoutTable } from 'src/schema/tables/strength-workout.table';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import {
  addToBests,
  countsForRecords,
  detectRecords,
  emptyBests,
  type E1rmFormula,
  type ExerciseBests,
  type PlateStock,
  type RecordKind,
} from 'src/strength/calc';
import { defaultGyms, kiloSetup, normalizeGyms, withKiloSetup } from 'src/strength/gyms';
import {
  parseStrengthTakeout,
  type ParsedStrengthTakeout,
  type StagedStrengthTakeout,
  type TakeoutExercise,
  type TakeoutRoutine,
  type TakeoutWorkout,
} from 'src/strength/kondis-import';
import {
  equipmentFromName,
  exerciseNameKey,
  parseStrengthLogCsv,
  strengthLogExerciseKeys,
  type ImportedWorkout,
} from 'src/strength/strengthlog-import';
import { STRENGTH_CHECKSUM_PREFIX, type LiveStrengthProgress } from 'src/strength/types';
import {
  activeSeconds,
  buildBests,
  buildLiveProgress,
  buildSummary,
  changedLifts,
  defaultWorkoutName,
  exerciseOrder,
  findWorkoutRecords,
  isDefaultName,
  orderSets,
  toRecordSet,
  type OrderedSet,
} from 'src/strength/workout';
import type { ActivityMetrics, CreateActivityInput, GeoPoint, KondisExecutor, KondisTransaction } from 'src/types';
import type { JobOf } from 'src/types/jobs';
import { directActivityRows, toActivityDto } from 'src/utils/direct-activity';
import { z } from 'zod';

export const DEFAULT_PLATES: PlateStock[] = [
  { weightKg: 25, count: 8 },
  { weightKg: 20, count: 2 },
  { weightKg: 15, count: 2 },
  { weightKg: 10, count: 2 },
  { weightKg: 5, count: 2 },
  { weightKg: 2.5, count: 2 },
  { weightKg: 1.25, count: 2 },
];

const DEFAULT_PREFERENCES: StrengthPreferencesDto = {
  defaultRestSeconds: 120,
  restTimer: false,
  autoStartRest: true,
  barKg: 20,
  collarKg: 0,
  plates: DEFAULT_PLATES,
  gyms: defaultGyms(20, 0, DEFAULT_PLATES),
  e1rmFormula: 'epley',
  shareLive: true,
  keepScreenOn: true,
};

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value === null ? null : iso(value));
const workoutLocation = (workout: Pick<StrengthWorkout, 'latitude' | 'longitude'>): GeoPoint | null =>
  workout.latitude === null || workout.longitude === null
    ? null
    : { latitude: workout.latitude, longitude: workout.longitude };
/**
A finished workout's clock, name and notes are fixed by finishing it or by the edit itself, so its only update op is
one that sets where it was done.
*/
const isLocationOnly = (op: Extract<WorkoutOpDto, { type: 'workout.update' }>) =>
  op.location !== undefined &&
  op.name === undefined &&
  op.notes === undefined &&
  op.bodyweightKg === undefined &&
  op.paused === undefined &&
  op.rest === undefined;

/**
Parse a StrengthLog export; a malformed file is a typed BadRequestError, anything else stays a defect.
*/
const parseStrengthLog = (csv: string): Effect.Effect<ImportedWorkout[], BadRequestError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(parseStrengthLogCsv(csv));
    } catch (error) {
      if (error instanceof BadRequestError) {
        return Effect.fail(error);
      }
      throw error;
    }
  });

const STRENGTH_ACTIVITY_NAME = 'Strength workout';
// How often a StrengthLog import moves its count on.
const PROGRESS_INTERVAL_MS = 1000;
// How many workouts an import writes in one transaction.
const IMPORT_BATCH_WORKOUTS = 25;

// A workout an import writes, with every row it takes.
type ImportedWorkoutRows = {
  startedAt: Date;
  upload: NewUpload;
  activity: { activity: CreateActivityInput['activity']; location: GeoPoint | null; metrics: ActivityMetrics };
  workout: Insertable<StrengthWorkoutTable>;
  blocks: StrengthBlock[];
  sets: (StrengthSet & { position: number })[];
};

// Sets in the order orderSets gives them, numbered from 1, without the fields it adds.
const positioned = (ordered: readonly OrderedSet<StrengthSet>[]) =>
  ordered.map(({ exerciseId: _exerciseId, blockIndex: _blockIndex, ...set }, index) => ({
    ...set,
    position: index + 1,
  }));

type WorkoutState = {
  workout: StrengthWorkout;
  blocks: StrengthBlock[];
  sets: StrengthSet[];
};

// What the workout.update ops of a batch change, written once at the end of it.
type WorkoutPatch = Partial<
  Pick<
    StrengthWorkout,
    | 'name'
    | 'notes'
    | 'bodyweight_kg'
    | 'latitude'
    | 'longitude'
    | 'paused_at'
    | 'paused_seconds'
    | 'rest_started_at'
    | 'rest_ends_at'
  >
>;

/**
The exercises with the highest estimated one-rep max, and every one tied with the last of them.
*/
const highestE1rms = (records: readonly { exercise_id: string; kind: RecordKind; value: number }[], limit: number) => {
  const e1rms = records.filter((record) => record.kind === 'e1rm').toSorted((left, right) => right.value - left.value);
  const lowest = e1rms[limit - 1]?.value ?? -Infinity;
  return e1rms.filter((record) => record.value >= lowest).map((record) => record.exercise_id);
};

export class StrengthService extends BaseService {
  private readonly strength: EffectRepository<StrengthRepository>;

  constructor(
    deps: BaseServiceDeps,
    strength: StrengthRepository,
    private readonly strengthProgress: StrengthProgressRepository,
  ) {
    super(deps);
    this.strength = effectRepository(strength);
  }

  // ---------- preferences

  /**
  Pass the transaction when one is open: the Worker's pool has one connection, so a query outside the transaction
  would wait for it forever.
  */
  getPreferences(userId: string, executor?: KondisExecutor): Effect.Effect<StrengthPreferencesDto, AppError> {
    return this.strength.getPreferences(userId, executor).pipe(Effect.map((row) => this.toPreferences(row)));
  }

  updatePreferences(
    userId: string,
    input: StrengthPreferencesUpdateDto,
  ): Effect.Effect<StrengthPreferencesDto, AppError> {
    return Effect.gen(this, function* () {
      const current = this.toPreferences(yield* this.strength.getPreferences(userId));
      // Gyms win. A client that knows no gyms changes the active kilo gym through bar, collar and plates.
      // Either way bar_kg, collar_kg and plates are rewritten to mirror that gym.
      const legacy = input.barKg !== undefined || input.collarKg !== undefined || input.plates !== undefined;
      const gyms = input.gyms
        ? normalizeGyms(input.gyms, current.gyms)
        : legacy
          ? withKiloSetup(current.gyms, input)
          : undefined;
      const kilo = gyms && kiloSetup(gyms);
      return yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const row = yield* this.strength.upsertPreferences(
            userId,
            DEFAULT_PLATES,
            {
              default_rest_seconds: input.defaultRestSeconds,
              rest_timer: input.restTimer,
              auto_start_rest: input.autoStartRest,
              bar_kg: kilo?.barKg,
              collar_kg: kilo?.collarKg,
              plates: kilo?.plates,
              gyms,
              e1rm_formula: input.e1rmFormula,
              share_live: input.shareLive,
              keep_screen_on: input.keepScreenOn,
            },
            trx,
          );
          const preferences = this.toPreferences(row);
          if (preferences.e1rmFormula !== current.e1rmFormula) {
            // Every stored e1RM record was found with the other formula.
            yield* this.jobRepository.queue(
              { name: JobName.StrengthRecordsRecompute, data: { userId } },
              { transaction: trx },
            );
          }
          return preferences;
        }),
      );
    });
  }

  // ---------- exercises

  listExercises(userId: string, query?: string): Effect.Effect<ExerciseDto[], AppError> {
    return this.strength
      .listExercises(userId, query)
      .pipe(Effect.map((rows) => rows.map((row) => this.toExercise(row))));
  }

  createExercise(userId: string, input: ExerciseCreateDto): Effect.Effect<ExerciseDto, AppError> {
    return Effect.gen(this, function* () {
      const id = yield* this.strength
        .createExercise({
          user_id: userId,
          name: input.name,
          equipment: input.equipment,
          measure: input.measure,
          category: input.category,
          unilateral: input.unilateral,
        })
        .pipe(
          Effect.catchIf(
            (error) => isUniqueViolation(error),
            () => Effect.fail(new ConflictError({ message: `You already have an exercise called ${input.name}` })),
          ),
        );
      return yield* this.getExerciseDto(userId, id);
    });
  }

  updateExercise(userId: string, id: string, input: ExerciseUpdateDto): Effect.Effect<ExerciseDto, AppError> {
    return Effect.gen(this, function* () {
      const updated = yield* this.strength
        .updateExercise(userId, id, {
          name: input.name,
          equipment: input.equipment,
          measure: input.measure,
          category: input.category,
          unilateral: input.unilateral,
          ...(input.archived !== undefined && { archived_at: input.archived ? new Date() : null }),
        })
        .pipe(
          Effect.catchIf(
            (error) => isUniqueViolation(error),
            () => Effect.fail(new ConflictError({ message: `You already have an exercise called ${input.name}` })),
          ),
        );
      if (!updated) {
        return yield* Effect.fail(new NotFoundError({ message: 'Only your own exercises can be changed' }));
      }
      return yield* this.getExerciseDto(userId, id);
    });
  }

  updateExercisePreference(
    userId: string,
    exerciseId: string,
    input: ExercisePreferenceUpdateDto,
  ): Effect.Effect<ExerciseDto, AppError> {
    return Effect.gen(this, function* () {
      yield* this.getExerciseDto(userId, exerciseId);
      yield* this.strength.upsertExercisePreference(userId, exerciseId, {
        rest_seconds: input.restSeconds,
        increment_kg: input.incrementKg,
        bar_kg: input.barKg,
        effort: input.effort,
        warmup_scheme: input.warmupScheme,
        sticky_note: input.stickyNote,
      });
      return yield* this.getExerciseDto(userId, exerciseId);
    });
  }

  /**
  The exercise with its last session and bests, for adding it to a workout.
  */
  getExerciseContext(userId: string, exerciseId: string): Effect.Effect<ExerciseContextDto, AppError> {
    return Effect.gen(this, function* () {
      const exercise = yield* this.getExerciseDto(userId, exerciseId);
      const preferences = yield* this.getPreferences(userId);
      const [previous, bests] = yield* Effect.all(
        [
          this.strength.listPreviousSessions(userId, [exerciseId]),
          this.historyBests(userId, [exerciseId], preferences.e1rmFormula),
        ],
        { concurrency: 'unbounded' },
      );
      return {
        exercise,
        previous: this.toPreviousSessions(previous)[0] ?? null,
        bests: this.toBestsDtos([exerciseId], bests)[0]!,
      };
    });
  }

  getExerciseDetail(userId: string, exerciseId: string): Effect.Effect<ExerciseDetailDto, AppError> {
    return Effect.gen(this, function* () {
      const exercise = yield* this.getExerciseDto(userId, exerciseId);
      const preferences = yield* this.getPreferences(userId);
      const [history, records] = yield* Effect.all(
        [this.strength.listHistorySets(userId, [exerciseId]), this.strength.listExerciseRecords(userId, exerciseId)],
        { concurrency: 'unbounded' },
      );
      const formula = preferences.e1rmFormula;
      const progressSets = history.map((set) => ({
        exerciseId,
        weightKg: set.weight_kg,
        reps: set.reps,
        kind: set.kind,
        failed: set.failed,
        completed: true,
        workoutId: set.workout_id,
        activityId: set.activity_id,
        startedAt: iso(set.started_at),
      }));
      const overall = this.strengthProgress.exerciseProgress(progressSets, formula);
      const setsByWorkout = Map.groupBy(progressSets, (set) => set.workoutId);
      const workouts = new Map(history.map((set) => [set.workout_id, set]));
      const recordKinds = Map.groupBy(
        records.filter((record) => record.previous_value !== null),
        (record) => record.workout_id,
      );
      const sessions = this.toPreviousSessions(history).map((session) => {
        const workout = workouts.get(session.workoutId)!;
        return {
          ...session,
          workoutName: workout.workout_name,
          activityId: workout.activity_id,
          records: [...new Set((recordKinds.get(session.workoutId) ?? []).map((record) => record.kind))],
        };
      });
      const e1rmSeries = sessions.flatMap((session) => {
        const best = this.strengthProgress.exerciseProgress(
          setsByWorkout.get(session.workoutId) ?? [],
          formula,
        ).bestE1rm;
        return best
          ? [
              {
                workoutId: session.workoutId,
                activityId: session.activityId,
                startedAt: session.startedAt,
                e1rm: best.e1rm,
                weightKg: best.weightKg,
                reps: best.reps,
              },
            ]
          : [];
      });
      return {
        exercise,
        bests: this.toBestsDtos([exerciseId], buildBests(progressSets, formula))[0]!,
        records: records.slice(0, 50).map((record) => ({
          ...this.toRecordDto(record),
          workoutId: record.workout_id,
          achievedAt: iso(record.achieved_at),
        })),
        sessions: sessions.toReversed(),
        e1rmSeries,
        heaviest: overall.heaviest,
        bestE1rm: overall.bestE1rm,
        repMaxes: overall.repMaxes,
      };
    });
  }

  /**
  Each lift's standing records, the lifts trained most lately first. Exercises without a weighted record are left out.
  */
  listBests(userId: string): Effect.Effect<StrengthBestsDto, AppError> {
    return this.standingBests(userId);
  }

  /**
  With a limit, only the lifts that can be among that many with the highest estimated one-rep max. Lifts tied at the
  limit are all kept, since the caller's order decides between them.
  */
  private standingBests(userId: string, limit?: number): Effect.Effect<StrengthBestsDto, AppError> {
    return Effect.gen(this, function* () {
      const [records, topSets] = yield* Effect.all(
        [this.strength.listBestRecords(userId), this.strength.listTopSetRecords(userId)],
        { concurrency: 'unbounded' },
      );
      const exerciseIds =
        limit === undefined ? [...new Set(records.map((row) => row.exercise_id))] : highestE1rms(records, limit);
      const [exercises, recency] = yield* Effect.all(
        [this.strength.getExercises(userId, exerciseIds), this.strength.listExerciseRecency(userId, exerciseIds)],
        { concurrency: 'unbounded' },
      );
      const recencyById = new Map(recency.map((row) => [row.exercise_id, row]));
      const best = (exerciseId: string, kind: 'e1rm' | 'heaviest') => {
        const row =
          kind === 'heaviest'
            ? topSets.find((record) => record.exercise_id === exerciseId)
            : records.find((record) => record.exercise_id === exerciseId && record.kind === kind);
        return row
          ? {
              // A rep record's value is its reps, so the top set's value is the weight it was done at.
              value: kind === 'heaviest' ? row.weight_kg : row.value,
              weightKg: row.weight_kg,
              reps: row.reps,
              workoutId: row.workout_id,
              achievedAt: iso(row.achieved_at),
            }
          : null;
      };
      const score = (exerciseId: string) => recencyById.get(exerciseId)?.recency ?? 0;
      return exercises
        .map((row) => this.toExercise(row))
        .toSorted((left, right) => score(right.id) - score(left.id) || left.name.localeCompare(right.name))
        .map((exercise) => {
          const lastTrainedAt = recencyById.get(exercise.id)?.last_trained_at;
          return {
            exercise,
            e1rm: best(exercise.id, 'e1rm'),
            heaviest: best(exercise.id, 'heaviest'),
            lastTrainedAt: lastTrainedAt ? iso(lastTrainedAt) : null,
          };
        });
    });
  }

  /**
  A visible person's lifts with the highest estimated one-rep max, best first.
  */
  profileBests(viewerId: string, targetId: string, limit = 2): Effect.Effect<StrengthBestsDto, AppError> {
    return Effect.gen(this, function* () {
      if (!(yield* this.socialRepository.canViewUser(viewerId, targetId))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const bests = yield* this.standingBests(targetId, limit);
      return bests
        .filter((best) => best.e1rm !== null)
        .toSorted((left, right) => (right.e1rm?.value ?? 0) - (left.e1rm?.value ?? 0))
        .slice(0, limit);
    });
  }

  // ---------- workouts

  getActive(userId: string): Effect.Effect<{ active: WorkoutWithContextDto | null }, AppError> {
    return Effect.gen(this, function* () {
      const workout = yield* this.strength.getActiveWorkout(userId);
      return { active: workout ? yield* this.withContext(userId, workout) : null };
    });
  }

  get(userId: string, id: string): Effect.Effect<WorkoutWithContextDto, AppError> {
    return Effect.gen(this, function* () {
      const workout = yield* this.requireWorkout(userId, id);
      return yield* this.withContext(userId, workout);
    });
  }

  start(userId: string, input: WorkoutCreateDto): Effect.Effect<WorkoutWithContextDto, AppError> {
    return Effect.gen(this, function* () {
      const existing = yield* this.strength.getWorkout(input.id);
      if (existing) {
        if (existing.user_id !== userId) {
          return yield* Effect.fail(new ConflictError({ message: 'That workout id is taken' }));
        }
        return yield* this.withContext(userId, existing);
      }
      const active = yield* this.strength.getActiveWorkout(userId);
      if (active) {
        return yield* Effect.fail(this.alreadyActive(active.id));
      }
      const startedAt = new Date(input.startedAt);
      const seed = yield* this.seedFor(userId, input);
      const name = input.name ?? seed.name ?? defaultWorkoutName(startedAt, input.timezoneOffsetMinutes);
      const { workout, live } = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const liveActivity = yield* this.strength.createLiveActivity(trx, {
            userId,
            workoutId: input.id,
            startedAt,
            progress: emptyProgress(input.id, name),
          });
          const created = yield* this.strength.createWorkout(trx, {
            id: input.id,
            user_id: userId,
            name,
            status: 'active',
            started_at: startedAt,
            ended_at: null,
            paused_at: null,
            rest_started_at: null,
            rest_ends_at: null,
            routine_id: input.routineId ?? null,
            live_activity_id: liveActivity.id,
            activity_id: null,
            bodyweight_kg: null,
            feeling: null,
            sleep: null,
            calories: null,
            stress: null,
            notes: null,
            summary: null,
            timezone_offset_minutes: input.timezoneOffsetMinutes,
          });
          const blocks = seed.blocks.map((block) => ({ ...block, workout_id: created.id }));
          yield* this.strength.insertWorkoutRows(trx, blocks, seed.sets);
          if (input.routineId) {
            yield* this.strength.touchRoutine(trx, userId, input.routineId!, startedAt);
          }
          const live = yield* this.refreshLive(
            trx,
            userId,
            { workout: created, blocks, sets: seed.sets },
            undefined,
            true,
          );
          return { workout: created, live };
        }),
      ).pipe(
        Effect.catchIf(
          (error) => isUniqueViolation(error, 'strength_workout_one_active_idx'),
          () =>
            this.strength
              .getActiveWorkout(userId)
              .pipe(Effect.flatMap((current) => Effect.fail(this.alreadyActive(current?.id ?? null)))),
        ),
      );
      yield* this.announce(userId, workout, live);
      return yield* this.withContext(userId, workout);
    });
  }

  /**
   * Applies a batch of edits in order. Each op id applies once, so a client can resend a batch
   * after a dropped connection. Concurrent edits to one row go to the latest client clock.
   */
  applyOps(userId: string, id: string, ops: readonly WorkoutOpDto[]): Effect.Effect<WorkoutOpsResultDto, AppError> {
    return Effect.gen(this, function* () {
      const result = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const workout = yield* this.strength.lockWorkout(id, userId, trx);
          if (!workout) {
            return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
          }
          if (workout.status !== 'active') {
            return yield* Effect.fail(
              new ConflictError({ message: 'This workout is finished and can no longer be edited' }),
            );
          }
          const fresh = yield* this.strength.claimOps(
            trx,
            id,
            ops.map((op) => op.opId),
          );
          const applied: string[] = [];
          if (fresh.size === 0) {
            return { workout, applied, live: undefined };
          }
          const blocksBefore = yield* this.strength.listBlocks(id, trx);
          const blockIds = new Set(blocksBefore.map((block) => block.id));
          const patch: WorkoutPatch = {};
          let blocksEdited = false;
          for (const op of ops) {
            if (!fresh.has(op.opId)) {
              continue;
            }
            fresh.delete(op.opId);
            if (op.type === 'workout.update') {
              Object.assign(patch, yield* this.workoutPatch({ ...workout, ...patch }, op));
            } else {
              yield* this.applyOp(trx, userId, id, blockIds, op);
              blocksEdited ||= op.type === 'block.upsert' || op.type === 'block.delete';
            }
            applied.push(op.opId);
          }
          const blocks = blocksEdited ? yield* this.strength.listBlocks(id, trx) : blocksBefore;
          const name = yield* this.followExercises(trx, userId, { ...workout, ...patch }, blocksBefore, blocks);
          const current = yield* this.strength.updateWorkout(trx, id, {
            ...patch,
            revision: workout.revision + 1,
            ...(name !== undefined && { name }),
          });
          const sets = yield* this.strength.listSets(id, trx);
          const live = yield* this.refreshLive(trx, userId, { workout: current, blocks, sets });
          return { workout: current, applied, live };
        }),
      );
      if (result.applied.length > 0) {
        yield* this.announce(userId, result.workout, result.live);
      }
      return { revision: result.workout.revision, applied: result.applied };
    });
  }

  finish(userId: string, id: string, input: WorkoutFinishDto): Effect.Effect<WorkoutWithContextDto, AppError> {
    return Effect.gen(this, function* () {
      const existing = yield* this.requireWorkout(userId, id);
      if (existing.status === 'finished') {
        return yield* this.withContext(userId, existing);
      }
      const result = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          yield* this.strength.lockHistory(trx, userId);
          const workout = yield* this.strength.lockWorkout(id, userId, trx);
          if (workout?.status === 'finished') {
            return { finished: workout, activityId: null, live: undefined };
          }
          if (!workout || workout.status !== 'active') {
            return yield* Effect.fail(new ConflictError({ message: 'This workout is no longer in progress' }));
          }
          const endedAt = new Date(input.endedAt);
          if (endedAt.getTime() < new Date(workout.started_at).getTime()) {
            return yield* Effect.fail(new BadRequestError({ message: 'A workout cannot end before it starts' }));
          }
          // Read under the history lock, like recomputeRecords, so a formula changed just before is used.
          const preferences = yield* this.getPreferences(userId, trx);
          const current = yield* this.strength.currentRecordsHash(trx, userId, preferences.e1rmFormula);
          const state = yield* this.loadState(trx, workout);
          // Sets never checked off were planned, not lifted. They go, and so do blocks left empty.
          const sets = state.sets.filter((set) => set.completed_at !== null);
          if (sets.length === 0) {
            return yield* Effect.fail(new BadRequestError({ message: 'Check off at least one set before finishing' }));
          }
          const usedBlocks = new Set(sets.map((set) => set.block_id));
          const blocks = state.blocks.filter((block) => usedBlocks.has(block.id));
          if (sets.length < state.sets.length || blocks.length < state.blocks.length) {
            const emptyBlocks = state.blocks.filter((block) => !usedBlocks.has(block.id));
            yield* this.strength.deleteUnfinished(
              trx,
              id,
              emptyBlocks.map((block) => block.id),
            );
          }

          const ordered = orderSets(blocks, sets);
          const exerciseIds = exerciseOrder(blocks);
          const plannedIds = exerciseOrder(state.blocks);
          const exercises = yield* this.exerciseDetails(trx, userId, plannedIds);
          const names = namesOf(exercises);
          const records = yield* this.findRecords(workout, ordered, preferences.e1rmFormula, trx);
          const pausedSeconds =
            workout.paused_seconds + (workout.paused_at ? Math.max(0, secondsBetween(workout.paused_at, endedAt)) : 0);
          const durationSeconds = activeSeconds(workout.started_at, endedAt, pausedSeconds, null);
          const summary = buildSummary(ordered, names, durationSeconds, records.length);
          const lifted = exerciseIds.flatMap((exerciseId) => names.get(exerciseId) ?? []);
          const planned = plannedIds.flatMap((exerciseId) => names.get(exerciseId) ?? []);
          const chosen = input.name ?? workout.name;
          // A name Kondis gave follows the lifts actually done, so skipped exercises drop out of it.
          const name =
            isDefaultName(chosen, workout, planned) || isDefaultName(chosen, workout, lifted)
              ? defaultWorkoutName(workout.started_at, workout.timezone_offset_minutes, lifted)
              : chosen;
          const notes = input.notes === undefined ? workout.notes : input.notes;

          const activityId = yield* this.createWorkoutActivity(trx, userId, {
            name,
            notes,
            startedAt: workout.started_at,
            endedAt,
            durationSeconds,
            timezoneOffsetMinutes: workout.timezone_offset_minutes,
            location: workoutLocation(workout),
          });
          yield* this.strength.insertRecords(
            trx,
            records.map(({ set, exerciseId, record }) => ({
              user_id: userId,
              exercise_id: exerciseId,
              workout_id: id,
              set_id: set.id,
              kind: record.kind,
              value: record.value,
              previous_value: record.previousValue,
              weight_kg: set.weight_kg!,
              reps: set.reps!,
              achieved_at: set.completed_at!,
            })),
          );
          const finished = yield* this.strength.updateWorkout(trx, id, {
            status: 'finished',
            name,
            notes,
            feeling: input.feeling === undefined ? workout.feeling : input.feeling,
            sleep: input.sleep === undefined ? workout.sleep : input.sleep,
            calories: input.calories === undefined ? workout.calories : input.calories,
            stress: input.stress === undefined ? workout.stress : input.stress,
            ended_at: endedAt,
            paused_at: null,
            paused_seconds: pausedSeconds,
            rest_started_at: null,
            rest_ends_at: null,
            activity_id: activityId,
            summary,
            revision: workout.revision + 1,
          });
          yield* this.keepRecordsCurrent(trx, userId, preferences.e1rmFormula, current, { id, to: finished.revision });
          yield* this.strength.clearOps(trx, id);
          const live = yield* this.refreshLive(
            trx,
            userId,
            { workout: finished, blocks, sets },
            { preferences, records, exercises },
          );
          return { finished, activityId, live };
        }),
      );
      if (result.activityId) {
        yield* this.announceActivity('ActivityCreate', result.activityId, STRENGTH_ACTIVITY_NAME);
        yield* this.announce(userId, result.finished, result.live);
      }
      return yield* this.withContext(userId, result.finished);
    });
  }

  /**
  The new name for a workout whose exercises changed while it still carries the name Kondis gave
  it, or undefined when its name stays.
  */
  private followExercises(
    trx: KondisTransaction,
    userId: string,
    workout: StrengthWorkout,
    blocksBefore: readonly StrengthBlock[],
    blocksAfter: readonly StrengthBlock[],
  ): Effect.Effect<string | undefined, AppError> {
    return Effect.gen(this, function* () {
      const before = exerciseOrder(blocksBefore);
      const after = exerciseOrder(blocksAfter);
      if (before.length === after.length && before.every((exerciseId, index) => exerciseId === after[index])) {
        return;
      }
      const names = yield* this.exerciseNames(trx, userId, [...new Set([...before, ...after])]);
      const named = (ids: readonly string[]) => ids.flatMap((exerciseId) => names.get(exerciseId) ?? []);
      if (!isDefaultName(workout.name, workout, named(before))) {
        return;
      }
      return defaultWorkoutName(workout.started_at, workout.timezone_offset_minutes, named(after));
    });
  }

  /**
  The upload, activity and metric rows of a workout's activity, which a strength workout has instead of a file.
  */
  private workoutActivityRows(
    userId: string,
    data: {
      name: string;
      notes: string | null;
      startedAt: Date | string;
      endedAt: Date;
      durationSeconds: number;
      timezoneOffsetMinutes: number | null;
      location: GeoPoint | null;
    },
  ) {
    const rows = directActivityRows(
      userId,
      {
        sport: ActivityType.WeightTraining,
        name: data.name,
        description: data.notes,
        tags: [],
        startedAt: iso(data.startedAt),
        timezoneOffsetMinutes: data.timezoneOffsetMinutes,
        metrics: {
          elapsedTime: secondsBetween(data.startedAt, data.endedAt),
          movingTime: data.durationSeconds,
          distance: null,
          elevationGain: null,
          elevationLoss: null,
          avgSpeed: null,
          maxSpeed: null,
          avgHr: null,
          maxHr: null,
          avgCadence: null,
          maxCadence: null,
          avgPower: null,
          maxPower: null,
          normalizedPower: null,
          calories: null,
        },
        streams: [],
        laps: [],
      },
      { uploadId: crypto.randomUUID(), activityId: crypto.randomUUID() },
      { originalName: STRENGTH_ACTIVITY_NAME, checksumPrefix: STRENGTH_CHECKSUM_PREFIX },
    );
    return {
      upload: rows.upload,
      activity: { activity: rows.activity.activity, location: data.location, metrics: rows.metrics },
    };
  }

  private createWorkoutActivity(
    trx: KondisTransaction,
    userId: string,
    data: Parameters<StrengthService['workoutActivityRows']>[1],
  ) {
    const rows = this.workoutActivityRows(userId, data);
    // No best-effort or route-match jobs: a strength workout has no streams.
    return Effect.gen(this, function* () {
      yield* this.uploadRepository.create(rows.upload, trx);
      return yield* this.activityRepository.create({ ...rows.activity, streams: [], laps: [] }, trx);
    });
  }

  /**
  Tells the owner's and followers' clients about the workout's activity once its transaction has committed.
  */
  private announceActivity(event: 'ActivityCreate' | 'ActivityUpdate', id: string, uploadFileName?: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(id);
      if (activity) {
        yield* this.eventRepository.emit(event, toActivityDto(activity, uploadFileName));
      }
    });
  }

  editFinished(userId: string, id: string, input: WorkoutEditDto): Effect.Effect<WorkoutWithContextDto, AppError> {
    return Effect.gen(this, function* () {
      const workout = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          yield* this.strength.lockHistory(trx, userId);
          const row = yield* this.strength.lockWorkout(id, userId, trx);
          if (!row) {
            return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
          }
          if (row.status !== 'finished' || row.revision !== input.revision || !row.activity_id || !row.ended_at) {
            return yield* Effect.fail(new ConflictError({ message: 'This workout changed. Reload it before editing' }));
          }
          const { e1rmFormula: formula } = yield* this.getPreferences(userId, trx);
          const current = yield* this.strength.currentRecordsHash(trx, userId, formula);
          const before = yield* this.loadState(trx, row);
          const blockIds = new Set(before.blocks.map((block) => block.id));
          const patch: WorkoutPatch = {};
          let liftsEdited = false;
          const writtenSets = new Set<string>();
          for (const op of input.ops) {
            if (op.type === 'workout.update' && !isLocationOnly(op)) {
              return yield* Effect.fail(
                new BadRequestError({ message: 'A finished workout can only have its location changed by an op' }),
              );
            }
            if (op.type === 'set.upsert' && op.completedAt === null) {
              return yield* Effect.fail(
                new BadRequestError({ message: 'Finished workouts only contain completed sets' }),
              );
            }
            if (op.type === 'workout.update') {
              Object.assign(patch, yield* this.workoutPatch({ ...row, ...patch }, op));
            } else {
              yield* this.applyOp(trx, userId, id, blockIds, op);
              liftsEdited = true;
              if (op.type === 'set.upsert') {
                writtenSets.add(op.id);
              }
            }
          }
          const edited = { ...row, ...patch };
          const state = yield* this.loadState(trx, row);
          if (state.sets.length === 0) {
            return yield* Effect.fail(new BadRequestError({ message: 'Keep at least one set in the workout' }));
          }
          const names = yield* this.exerciseNames(trx, userId, exerciseOrder(state.blocks));
          const duration = activeSeconds(row.started_at, row.ended_at, row.paused_seconds, null);
          const summary = buildSummary(
            orderSets(state.blocks, state.sets),
            names,
            duration,
            row.summary?.recordCount ?? 0,
          );
          if (edited.latitude !== row.latitude || edited.longitude !== row.longitude) {
            yield* this.activityRepository.setLocation(row.activity_id!, workoutLocation(edited), trx);
          }
          yield* this.activityRepository.update(
            row.activity_id!,
            {
              name: input.name,
              description: input.notes,
            },
            userId,
            trx,
          );
          const updated = yield* this.strength.updateWorkout(trx, id, {
            ...patch,
            name: input.name,
            notes: input.notes,
            summary,
            revision: row.revision + 1,
          });
          if (liftsEdited) {
            // Unless the records were current, those of the lifts left as they were can be wrong too.
            const lifts =
              current === undefined
                ? exerciseOrder([...before.blocks, ...state.blocks])
                : changedLifts(before, state, writtenSets);
            yield* lifts.length > 0
              ? this.recomputeRecords(trx, userId, formula, lifts)
              : this.strength.refreshSummaryRecordCounts(trx, userId);
          }
          yield* this.keepRecordsCurrent(trx, userId, formula, current, {
            id,
            from: row.revision,
            to: updated.revision,
          });
          if (!liftsEdited) {
            return updated;
          }
          return yield* this.strength.getWorkout(id, userId, trx);
        }),
      );
      if (!workout) {
        return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
      }
      yield* this.announceActivity('ActivityUpdate', workout.activity_id!);
      return yield* this.withContext(userId, workout);
    });
  }

  queueStrengthLogImport(userId: string, csv: string) {
    return Effect.gen(this, function* () {
      const workouts = yield* parseStrengthLog(csv);
      const importId = crypto.randomUUID();
      yield* this.strength.createImport({ id: importId, user_id: userId, total: workouts.length });
      yield* this.jobRepository.queue({ name: JobName.StrengthLogImport, data: { userId, importId, csv } });
      return { importId, workouts: workouts.length };
    });
  }

  getStrengthLogImport(userId: string, id: string) {
    return Effect.gen(this, function* () {
      const row = yield* this.strength.getImport(userId, id);
      if (!row) {
        return yield* Effect.fail(new NotFoundError({ message: 'Import not found' }));
      }
      const { id: importId, ...progress } = row;
      return { importId, ...progress };
    });
  }

  /**
  Workouts land a batch at a time, each batch in its own transaction, so progress is visible while the import runs
  (the worker's pool has a single connection). A retry skips the workouts that already landed, which is also what
  makes it safe for those transactions not to wait for the disk (lockHistoryForImport).
  */
  handleStrengthLogImport({
    userId,
    importId,
    csv,
  }: JobOf<JobName.StrengthLogImport>): Effect.Effect<JobStatus, AppError> {
    const progress = (values: Parameters<StrengthRepository['updateImport']>[1]) =>
      importId ? this.strength.updateImport(importId, values) : Effect.void;
    return Effect.gen(this, function* () {
      const imported = yield* parseStrengthLog(csv);
      yield* progress({ status: 'processing', total: imported.length, processed: 0, duplicates: 0 });
      const exercises = yield* this.importStrengthLogExercises(userId, imported);
      const { inserted, duplicates } = yield* this.writeImportedWorkouts(
        userId,
        imported.map((workout) => this.strengthLogRows(userId, workout, exercises)),
        { progress: (processed, duplicates) => progress({ processed, duplicates }) },
      );
      // Also when every workout was already there: an earlier try may have written them and then stopped.
      if (inserted + duplicates > 0) {
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.strength.lockHistory(trx, userId);
            yield* this.recomputeAllRecords(trx, userId);
          }),
        );
      }
      yield* progress({ status: 'completed', processed: imported.length, duplicates });
      return inserted === 0 ? JobStatus.Skipped : JobStatus.Success;
    }).pipe(Effect.tapErrorCause(() => progress({ status: 'failed' })));
  }

  /**
  Finds or makes every exercise a StrengthLog export names, before any workout is written. StrengthLog exports only
  names: a few map to built-ins by key, the rest match the lifter's exercises by name or become new ones.
  */
  private importStrengthLogExercises(userId: string, imported: readonly ImportedWorkout[]) {
    return Effect.gen(this, function* () {
      const catalog = yield* this.strength.listExercises(userId);
      const keys = new Map(catalog.filter(({ key }) => key !== null).map((exercise) => [exercise.key, exercise]));
      const names = new Map(
        catalog.map((exercise) => [exerciseNameKey(exercise.name), { id: exercise.id, name: exercise.name }]),
      );
      const found = new Map<string, { id: string; name: string }>();
      for (const workout of imported) {
        for (const row of workout.sets) {
          const nameKey = exerciseNameKey(row.exercise);
          if (found.has(nameKey)) {
            continue;
          }
          let exercise = keys.get(strengthLogExerciseKeys[nameKey]) ?? names.get(nameKey);
          if (!exercise) {
            const exerciseId = yield* this.strength.createExercise({
              user_id: userId,
              name: row.exercise,
              equipment: equipmentFromName(row.exercise),
              measure: 'weight_reps',
              category: 'full_body',
            });
            exercise = { id: exerciseId, name: row.exercise };
          }
          found.set(nameKey, exercise);
        }
      }
      return found;
    });
  }

  private strengthLogRows(
    userId: string,
    workout: ImportedWorkout,
    exercises: ReadonlyMap<string, { id: string; name: string }>,
  ): ImportedWorkoutRows {
    const id = crypto.randomUUID();
    const blocks: StrengthBlock[] = [];
    const sets: StrengthSet[] = [];
    const namesById = new Map<string, string>();
    const specialSets = new Map<string, string>();
    let previousKey = '';
    for (const row of workout.sets) {
      const exercise = exercises.get(exerciseNameKey(row.exercise))!;
      namesById.set(exercise.id, exercise.name);
      const group = `${exercise.id}:${row.specialSet}`;
      if (group !== previousKey) {
        if (row.specialSet && !specialSets.has(row.specialSet)) {
          specialSets.set(row.specialSet, crypto.randomUUID());
        }
        blocks.push({
          id: crypto.randomUUID(),
          workout_id: id,
          exercise_id: exercise.id,
          position: blocks.length + 1,
          superset_key: specialSets.get(row.specialSet) ?? null,
          rest_seconds: null,
          note: null,
          client_updated_at: workout.startedAt,
        });
        previousKey = group;
      }
      sets.push(
        newSet(blocks.at(-1)!.id, sets.length + 1, row.checked, {
          kind: row.kind,
          weight_kg: row.weightKg,
          reps: row.reps,
          completed_at: row.checked,
          failed: row.failed,
          note: row.note,
        }),
      );
    }
    const ordered = orderSets(blocks, sets).toSorted(
      (a, b) => a.blockIndex - b.blockIndex || +new Date(a.completed_at!) - +new Date(b.completed_at!),
    );
    const durationSeconds = activeSeconds(workout.startedAt, workout.endedAt, 0, null);
    const activity = this.workoutActivityRows(userId, {
      ...workout,
      durationSeconds,
      timezoneOffsetMinutes: null,
      location: null,
    });
    return {
      ...activity,
      startedAt: workout.startedAt,
      workout: {
        id,
        user_id: userId,
        status: 'finished',
        name: workout.name,
        notes: workout.notes,
        started_at: workout.startedAt,
        ended_at: workout.endedAt,
        feeling: workout.feeling,
        activity_id: activity.activity.activity.id!,
        summary: buildSummary(ordered, namesById, durationSeconds, 0),
      },
      blocks,
      sets: positioned(ordered),
    };
  }

  /**
  Writes the workouts an import brings, IMPORT_BATCH_WORKOUTS to a transaction and each table of a batch in one
  statement. A workout that starts when one of the lifter's finished workouts does is already there and is skipped,
  as is a second one with the same start in the import. With `isolateFailures`, a batch the database refuses is
  written again one workout at a time, so only the workouts that fail are left out; without it the import fails.
  */
  private writeImportedWorkouts(
    userId: string,
    workouts: readonly ImportedWorkoutRows[],
    options: {
      isolateFailures?: boolean;
      progress?: (processed: number, duplicates: number) => Effect.Effect<void, AppError>;
    } = {},
  ): Effect.Effect<{ inserted: number; duplicates: number; failed: number }, AppError> {
    return Effect.gen(this, function* () {
      const counts = { inserted: 0, duplicates: 0, failed: 0 };
      const written = new Set<number>();
      let reportedAt = Date.now();
      const write = (batch: readonly ImportedWorkoutRows[]) =>
        Effect.gen(this, function* () {
          const result = yield* this.writeWorkoutBatch(userId, batch, written);
          for (const start of result.starts) {
            written.add(start);
          }
          counts.inserted += result.starts.size;
          counts.duplicates += batch.length - result.starts.size;
        });
      // Why the database would not take these workouts, if it would not. Any other failure ends the import.
      const refused = (batch: readonly ImportedWorkoutRows[]) =>
        write(batch).pipe(Effect.as(undefined), Effect.catchIf(isDataError, Effect.succeed));
      for (let offset = 0; offset < workouts.length; offset += IMPORT_BATCH_WORKOUTS) {
        const batch = workouts.slice(offset, offset + IMPORT_BATCH_WORKOUTS);
        if (!options.isolateFailures) {
          yield* write(batch);
        } else if (yield* refused(batch)) {
          for (const workout of batch) {
            const error = yield* refused([workout]);
            if (error) {
              counts.failed++;
              this.logger.warn(`Imported workout ${iso(workout.startedAt)} not written: ${String(error)}`);
            }
          }
        }
        // Each report is a commit that waits for the disk, so the count moves on at most once a second.
        if (options.progress && Date.now() - reportedAt >= PROGRESS_INTERVAL_MS) {
          reportedAt = Date.now();
          yield* options.progress(offset + batch.length, counts.duplicates);
        }
      }
      return counts;
    });
  }

  // One transaction of writeImportedWorkouts. Returns the starts of the workouts it wrote.
  private writeWorkoutBatch(
    userId: string,
    batch: readonly ImportedWorkoutRows[],
    written: ReadonlySet<number>,
  ): Effect.Effect<{ starts: Set<number> }, AppError> {
    return inTransaction(this.databaseRepository, (trx) =>
      Effect.gen(this, function* () {
        yield* this.strength.lockHistoryForImport(trx, userId);
        const existing = yield* this.strength.finishedStartsAmong(
          trx,
          userId,
          batch.map(({ startedAt }) => startedAt),
        );
        const starts = new Set<number>();
        const fresh = batch.filter(({ startedAt }) => {
          const start = startedAt.getTime();
          if (existing.has(start) || written.has(start) || starts.has(start)) {
            return false;
          }
          starts.add(start);
          return true;
        });
        // Each row's parent first: upload, activity with its metrics, workout, blocks, sets.
        yield* this.uploadRepository.createMany(
          fresh.map(({ upload }) => upload),
          trx,
        );
        yield* this.activityRepository.createWithoutStreams(
          fresh.map(({ activity }) => activity),
          trx,
        );
        yield* this.strength.insertWorkouts(
          trx,
          fresh.map(({ workout }) => workout),
        );
        yield* this.strength.insertWorkoutRows(
          trx,
          fresh.flatMap(({ blocks }) => blocks),
          fresh.flatMap(({ sets }) => sets),
        );
        return { starts };
      }),
    );
  }

  /**
  The strength training of a Kondis takeout: exercises (built-ins matched by key, the lifter's own by name), routines,
  settings when the lifter has none yet, and finished workouts with every set. A workout already logged with the same
  start is skipped, so importing a takeout twice adds nothing.
  */
  handleStrengthTakeoutImport({
    userId,
    storagePath,
  }: JobOf<JobName.StrengthTakeoutImport>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const raw = yield* Effect.catchIf(
        this.storageRepository.read(storagePath),
        ({ cause }) => (cause as { code?: string } | undefined)?.code === 'ENOENT',
        () => Effect.succeed(undefined),
      );
      if (!raw) {
        this.logger.warn(`Strength takeout ${storagePath} is gone`);
        return JobStatus.Skipped;
      }
      const takeout = parseStrengthTakeout(JSON.parse(raw.toString('utf8')) as StagedStrengthTakeout);
      const hadPreferences = (yield* this.strength.getPreferences(userId)) !== undefined;
      const exercises = yield* this.importTakeoutExercises(userId, takeout, !hadPreferences);
      const routines = yield* this.importTakeoutRoutines(userId, takeout.routines, exercises.resolved);
      if (!hadPreferences && takeout.general) {
        yield* Effect.catchAll(this.updatePreferences(userId, takeout.general), (error) =>
          Effect.sync(() => this.logger.warn(`Strength takeout settings not imported: ${String(error)}`)),
        );
      }

      const { inserted, duplicates, failed } = yield* this.writeImportedWorkouts(
        userId,
        takeout.workouts
          .filter((workout) => workout.status === 'finished' && workout.ended_at)
          .map((workout) => this.takeoutWorkoutRows(userId, workout, exercises.forBlock, routines)),
        { isolateFailures: true },
      );
      // Also when every workout was already there: an earlier try may have written them and then stopped.
      if (inserted + duplicates > 0) {
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.strength.lockHistory(trx, userId);
            yield* this.recomputeAllRecords(trx, userId);
          }),
        );
      }
      yield* this.storageRepository.delete(storagePath);
      this.logger.log(
        `Strength takeout for ${userId}: ${inserted} workouts imported, ${duplicates} already there, ` +
          `${takeout.invalid + failed} unreadable`,
      );
      return inserted === 0 ? JobStatus.Skipped : JobStatus.Success;
    });
  }

  /**
  Finds or makes every exercise the takeout names, before any workout is written, so a workout that fails cannot take
  an exercise other workouts use down with it. Per-exercise settings are kept when the lifter had none for it.
  */
  private importTakeoutExercises(userId: string, takeout: ParsedStrengthTakeout, applyPreferences: boolean) {
    return Effect.gen(this, function* () {
      const catalog = yield* this.strength.listExercises(userId);
      type Found = { id: string; name: string };
      const byKey = new Map<string, Found>(
        catalog.flatMap(({ id, key, name }) => (key === null ? [] : [[key, { id, name }]])),
      );
      // The lifter's own exercises win over built-ins of the same name.
      const byName = new Map<string, Found>(
        catalog
          .toSorted((a, b) => Number(a.user_id !== null) - Number(b.user_id !== null))
          .map(({ id, name }) => [exerciseNameKey(name), { id, name }]),
      );
      const hasPreference = new Set(catalog.filter((exercise) => exercise.has_preference).map(({ id }) => id));
      const resolved = new Map<string, Found>();

      const find = (key: string | null, name: string) =>
        (key === null ? undefined : byKey.get(key)) ?? byName.get(exerciseNameKey(name));
      const create = (
        values: Omit<TakeoutExercise, 'id' | 'custom' | 'key' | 'archived_at'> & { archived_at?: Date },
      ) =>
        Effect.gen(this, function* () {
          const exercise = {
            id: yield* this.strength.createExercise({ user_id: userId, ...values }),
            name: values.name,
          };
          byName.set(exerciseNameKey(values.name), exercise);
          return exercise;
        });

      for (const exported of takeout.exercises) {
        // A built-in this server does not have becomes one of the lifter's own.
        const exercise =
          find(exported.key, exported.name) ??
          (yield* create({
            name: exported.name,
            equipment: exported.equipment,
            measure: exported.measure,
            category: exported.category,
            unilateral: exported.unilateral,
            ...(exported.archived_at && { archived_at: new Date(exported.archived_at) }),
          }));
        resolved.set(exported.id, exercise);
      }
      // Exercises a workout names that exercises.json lacks, as in a part without it.
      for (const workout of takeout.workouts) {
        for (const block of workout.exercises) {
          if (resolved.has(block.exercise_id)) {
            continue;
          }
          resolved.set(
            block.exercise_id,
            find(block.exercise_key, block.exercise_name) ??
              (yield* create({
                name: block.exercise_name,
                equipment: equipmentFromName(block.exercise_name),
                measure: 'weight_reps',
                category: 'full_body',
                unilateral: false,
              })),
          );
        }
      }

      if (applyPreferences) {
        for (const preference of takeout.exercisePreferences) {
          const exercise = resolved.get(preference.exercise_id);
          if (!exercise || hasPreference.has(exercise.id)) {
            continue;
          }
          hasPreference.add(exercise.id);
          yield* this.strength.upsertExercisePreference(userId, exercise.id, {
            rest_seconds: preference.rest_s,
            increment_kg: preference.increment_kg,
            bar_kg: preference.bar_kg,
            ...(preference.effort && { effort: preference.effort }),
            warmup_scheme: preference.warmup_scheme,
            sticky_note: preference.sticky_note,
          });
        }
      }
      return {
        resolved,
        forBlock: (block: TakeoutWorkout['exercises'][number]) => resolved.get(block.exercise_id)!,
      };
    });
  }

  // Routines the lifter has no routine of the same name for, keyed by their id in the takeout.
  private importTakeoutRoutines(
    userId: string,
    routines: readonly TakeoutRoutine[],
    exercises: ReadonlyMap<string, { id: string }>,
  ) {
    return Effect.gen(this, function* () {
      const existing = new Map(
        (yield* this.strength.listRoutines(userId)).map((routine) => [routine.name.toLowerCase(), routine.id]),
      );
      const ids = new Map<string, string>();
      for (const routine of routines) {
        const known = existing.get(routine.name.toLowerCase());
        if (known) {
          ids.set(routine.id, known);
          continue;
        }
        const created = yield* this.strength.createRoutine({
          user_id: userId,
          name: routine.name,
          notes: routine.notes,
          position: routine.position,
          last_used_at: routine.last_used_at === null ? null : new Date(routine.last_used_at),
          plan: {
            blocks: routine.plan.blocks.flatMap((block) => {
              const exercise = exercises.get(block.exerciseId);
              return exercise ? [{ ...block, exerciseId: exercise.id }] : [];
            }),
          },
        });
        existing.set(routine.name.toLowerCase(), created.id);
        ids.set(routine.id, created.id);
      }
      return ids;
    });
  }

  private takeoutWorkoutRows(
    userId: string,
    workout: TakeoutWorkout,
    exerciseFor: (block: TakeoutWorkout['exercises'][number]) => { id: string; name: string },
    routines: ReadonlyMap<string, string>,
  ): ImportedWorkoutRows {
    {
      const id = crypto.randomUUID();
      const startedAt = new Date(workout.started_at);
      const endedAt = new Date(workout.ended_at!);
      const blocks: StrengthBlock[] = [];
      const sets: StrengthSet[] = [];
      const namesById = new Map<string, string>();
      const supersets = new Map<string, string>();
      for (const block of workout.exercises.toSorted((a, b) => a.position - b.position)) {
        const exercise = exerciseFor(block);
        namesById.set(exercise.id, exercise.name);
        if (block.superset_key && !supersets.has(block.superset_key)) {
          supersets.set(block.superset_key, crypto.randomUUID());
        }
        const blockId = crypto.randomUUID();
        blocks.push({
          id: blockId,
          workout_id: id,
          exercise_id: exercise.id,
          position: blocks.length + 1,
          superset_key: block.superset_key ? supersets.get(block.superset_key)! : null,
          rest_seconds: block.rest_s,
          note: block.note,
          client_updated_at: endedAt,
        });
        for (const set of block.sets.toSorted((a, b) => a.position - b.position)) {
          sets.push(
            newSet(blockId, sets.length + 1, endedAt, {
              kind: set.kind,
              weight_kg: set.weight_kg,
              entered_unit: set.entered_unit,
              reps: set.reps,
              duration_seconds: set.duration_s,
              distance_m: set.distance_m,
              rpe: set.rpe,
              rir: set.rir,
              failed: set.failed,
              max_reps: set.max_reps,
              note: set.note,
              completed_at: set.completed_at === null ? null : new Date(set.completed_at),
              target_weight_kg: set.target_weight_kg,
              target_reps: set.target_reps,
              target_rpe: set.target_rpe,
            }),
          );
        }
      }
      const ordered = orderSets(blocks, sets);
      const durationSeconds = activeSeconds(startedAt, endedAt, workout.paused_s, null);
      const activity = this.workoutActivityRows(userId, {
        name: workout.name,
        notes: workout.notes,
        startedAt,
        endedAt,
        durationSeconds,
        timezoneOffsetMinutes: workout.timezone_offset_minutes,
        location: workout.location,
      });
      return {
        ...activity,
        startedAt,
        workout: {
          id,
          user_id: userId,
          status: 'finished',
          name: workout.name,
          notes: workout.notes,
          started_at: startedAt,
          ended_at: endedAt,
          paused_seconds: workout.paused_s,
          routine_id: workout.routine_id === null ? null : (routines.get(workout.routine_id) ?? null),
          bodyweight_kg: workout.bodyweight_kg,
          feeling: workout.feeling,
          sleep: workout.sleep,
          stress: workout.stress,
          calories: workout.calories_kcal,
          timezone_offset_minutes: workout.timezone_offset_minutes,
          latitude: workout.location?.latitude ?? null,
          longitude: workout.location?.longitude ?? null,
          activity_id: activity.activity.activity.id!,
          summary: buildSummary(ordered, namesById, durationSeconds, 0),
        },
        blocks,
        sets: positioned(ordered),
      };
    }
  }

  handleRecordsRecompute({ userId }: JobOf<JobName.StrengthRecordsRecompute>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          yield* this.strength.lockHistory(trx, userId);
          yield* this.recomputeAllRecords(trx, userId);
        }),
      );
      return JobStatus.Success;
    });
  }

  /**
  Takes the formula from the transaction, which must hold the history lock, so a recompute that waited for another
  uses the latest one.
  */
  private recomputeAllRecords(trx: KondisTransaction, userId: string) {
    return Effect.gen(this, function* () {
      const { e1rmFormula: formula } = yield* this.getPreferences(userId, trx);
      const workouts = yield* this.strength.hashFinishedWorkouts(trx, userId);
      yield* this.recomputeRecords(trx, userId, formula);
      yield* this.strength.setRecordsCurrent(trx, userId, formula, workouts);
    });
  }

  /**
  Finds the records of the given exercises, or of all, again. The records of one exercise do not depend on another's.
  */
  private recomputeRecords(
    trx: KondisTransaction,
    userId: string,
    formula: E1rmFormula,
    exerciseIds?: readonly string[],
  ) {
    return Effect.gen(this, function* () {
      const lifts = yield* this.strength.listFinishedLifts(trx, userId, exerciseIds);
      const bests = new Map<string, ReturnType<typeof emptyBests>>();
      const records = lifts.flatMap((lift) => {
        const best = bests.get(lift.exercise_id) ?? emptyBests();
        const set = toRecordSet(lift);
        bests.set(lift.exercise_id, addToBests(best, set, formula));
        return detectRecords(best, set, formula).map((record) => ({
          user_id: userId,
          exercise_id: lift.exercise_id,
          workout_id: lift.workout_id,
          set_id: lift.id,
          kind: record.kind,
          value: record.value,
          previous_value: record.previousValue,
          weight_kg: lift.weight_kg!,
          reps: lift.reps!,
          achieved_at: lift.completed_at!,
        }));
      });
      // Only workouts whose records changed are written, each whole, so its records stay in the order they were set.
      const stored = Map.groupBy(
        yield* this.strength.listUserRecords(trx, userId, exerciseIds),
        (record) => record.workout_id,
      );
      const found = Map.groupBy(records, (record) => record.workout_id);
      const changed = new Set(
        [...new Set([...stored.keys(), ...found.keys()])].filter(
          (workoutId) => recordsKey(stored.get(workoutId)) !== recordsKey(found.get(workoutId)),
        ),
      );
      yield* this.strength.deleteRecords(
        trx,
        [...changed].flatMap((workoutId) => (stored.get(workoutId) ?? []).map((record) => record.id)),
      );
      const added = records.filter((record) => changed.has(record.workout_id));
      for (let offset = 0; offset < added.length; offset += 1000) {
        yield* this.strength.insertRecords(trx, added.slice(offset, offset + 1000));
      }
      yield* this.strength.refreshSummaryRecordCounts(trx, userId);
    });
  }

  /**
  After one workout was finished or edited and its records found with this formula. `current` is what
  currentRecordsHash gave before that. When the records were current then, they still are. Otherwise all are searched
  again, so that the bests can be read from them.
  */
  private keepRecordsCurrent(
    trx: KondisTransaction,
    userId: string,
    formula: E1rmFormula,
    current: string | undefined,
    changed: { id: string; from?: number; to: number },
  ) {
    return Effect.gen(this, function* () {
      if (current !== undefined) {
        yield* this.strength.setRecordsCurrent(trx, userId, formula, current, changed);
        return;
      }
      yield* this.jobRepository.queue(
        { name: JobName.StrengthRecordsRecompute, data: { userId } },
        { transaction: trx },
      );
    });
  }

  /**
  Throws away a workout in progress. A finished workout goes by deleting its activity.
  */
  discard(userId: string, id: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const result = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const workout = yield* this.strength.lockWorkout(id, userId, trx);
          if (!workout) {
            return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
          }
          if (workout.status === 'finished') {
            return yield* Effect.fail(
              new ConflictError({ message: 'This workout is finished. Delete its activity to remove it' }),
            );
          }
          const state = yield* this.loadState(trx, workout);
          const live = yield* this.refreshLive(trx, userId, { ...state, workout: { ...workout, status: 'discarded' } });
          yield* this.strength.deleteWorkout(trx, id);
          return { workout, live };
        }),
      );
      // A newer revision, so a client that only refreshes on newer revisions still drops the workout.
      yield* this.announce(
        userId,
        { ...result.workout, status: 'discarded', revision: result.workout.revision + 1 },
        result.live,
      );
    });
  }

  listWorkouts(userId: string, cursor: string | undefined, limit: number): Effect.Effect<WorkoutListDto, AppError> {
    return Effect.gen(this, function* () {
      const before = cursor ? decodeCursor(cursor) : undefined;
      if (cursor && !before) {
        return yield* Effect.fail(new BadRequestError({ message: 'Invalid cursor' }));
      }
      const rows = yield* this.strength.listFinishedWorkouts(userId, limit + 1, before);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        workouts: page.map((row) => ({
          id: row.id,
          name: row.name,
          startedAt: iso(row.started_at),
          activityId: row.activity_id,
          summary: row.summary,
        })),
        nextCursor: rows.length > limit && last ? encodeCursor(new Date(last.started_at), last.id) : null,
      };
    });
  }

  /**
  A workout as its owner's followers see it: what was lifted, without notes, targets or the rest timer.
  */
  getLiveView(viewerId: string, id: string): Effect.Effect<LiveWorkoutViewDto, AppError> {
    return Effect.gen(this, function* () {
      const visible = yield* this.strength.canViewWorkout(id, viewerId);
      const workout = visible && (yield* this.strength.getWorkout(id));
      if (!workout || workout.status === 'discarded') {
        return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
      }
      const preferences = yield* this.getPreferences(workout.user_id);
      if (workout.user_id !== viewerId && workout.status === 'active' && !preferences.shareLive) {
        return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
      }
      const [state, athlete] = yield* Effect.all([
        this.loadState(undefined, workout),
        this.socialRepository.getUser(workout.user_id),
      ]);
      if (!athlete) {
        return yield* Effect.fail(new NotFoundError({ message: 'Workout not found' }));
      }
      const ordered = orderSets(state.blocks, state.sets).filter((set) => set.completed_at !== null);
      const exerciseIds = [...new Set(state.blocks.map((block) => block.exercise_id))];
      const exercises = yield* this.strength.getExerciseNames(workout.user_id, exerciseIds);
      // Each lift carries its equipment and bar, so even a lift with no set that counted is drawn as loaded.
      const lifts = new Map(
        exercises.map((exercise) => [
          exercise.id,
          {
            exerciseName: exercise.name,
            equipment: exercise.equipment,
            barKg: exercise.equipment === 'barbell' ? (exercise.bar_kg ?? preferences.barKg) : null,
          },
        ]),
      );
      const recordsBySet = yield* this.recordsBySet(workout, ordered, preferences.e1rmFormula);
      const blocks: LiveWorkoutViewDto['blocks'] = [];
      for (const set of ordered) {
        const view = {
          kind: set.kind,
          weightKg: set.weight_kg,
          enteredUnit: set.entered_unit,
          reps: set.reps,
          durationSeconds: set.duration_seconds,
          distanceM: set.distance_m,
          failed: set.failed,
          maxReps: set.max_reps,
          rpe: set.rpe,
          rir: set.rir,
          records: recordsBySet.get(set.id) ?? [],
        };
        const last = blocks.at(-1);
        if (last && last.exerciseId === set.exerciseId) {
          last.sets.push(view);
        } else {
          blocks.push({
            exerciseId: set.exerciseId,
            ...(lifts.get(set.exerciseId) ?? { exerciseName: '', equipment: 'other', barKg: null }),
            sets: [view],
          });
        }
      }
      return {
        athlete,
        status: workout.status,
        name: workout.name,
        startedAt: iso(workout.started_at),
        pausedAt: isoOrNull(workout.paused_at),
        pausedSeconds: workout.paused_seconds,
        activityId: workout.activity_id,
        blocks,
      };
    });
  }

  /**
  The strength summary behind an activity, for the activity page and the feed.
  */
  getByActivityId(activityId: string) {
    return this.strength.getWorkoutByActivityId(activityId);
  }

  // ---------- routines

  listRoutines(userId: string): Effect.Effect<RoutineDto[], AppError> {
    return this.strength.listRoutines(userId).pipe(Effect.map((rows) => rows.map((row) => this.toRoutine(row))));
  }

  createRoutine(userId: string, input: RoutineInputDto): Effect.Effect<RoutineDto, AppError> {
    return Effect.gen(this, function* () {
      yield* this.requireExercises(
        userId,
        input.plan.blocks.map((block) => block.exerciseId),
      );
      const row = yield* this.strength.createRoutine({
        user_id: userId,
        name: input.name,
        notes: input.notes,
        position: input.position,
        plan: input.plan,
        last_used_at: null,
      });
      return this.toRoutine(row);
    });
  }

  updateRoutine(userId: string, id: string, input: RoutineInputDto): Effect.Effect<RoutineDto, AppError> {
    return Effect.gen(this, function* () {
      yield* this.requireExercises(
        userId,
        input.plan.blocks.map((block) => block.exerciseId),
      );
      const row = yield* this.strength.updateRoutine(userId, id, {
        name: input.name,
        notes: input.notes,
        position: input.position,
        plan: input.plan,
      });
      if (!row) {
        return yield* Effect.fail(new NotFoundError({ message: 'Routine not found' }));
      }
      return this.toRoutine(row);
    });
  }

  deleteRoutine(userId: string, id: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      if (!(yield* this.strength.deleteRoutine(userId, id))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Routine not found' }));
      }
    });
  }

  // ---------- internals

  /**
  What a workout.update op changes in the workout as the ops before it left it.
  */
  private workoutPatch(
    workout: StrengthWorkout,
    op: Extract<WorkoutOpDto, { type: 'workout.update' }>,
  ): Effect.Effect<WorkoutPatch, BadRequestError> {
    return Effect.gen(this, function* () {
      const at = new Date(op.at);
      const patch: WorkoutPatch = {};
      if (op.name !== undefined) {
        patch.name = op.name;
      }
      if (op.notes !== undefined) {
        patch.notes = op.notes;
      }
      if (op.bodyweightKg !== undefined) {
        patch.bodyweight_kg = op.bodyweightKg;
      }
      if (op.location !== undefined) {
        patch.latitude = op.location?.latitude ?? null;
        patch.longitude = op.location?.longitude ?? null;
      }
      if (op.paused === true && !workout.paused_at) {
        patch.paused_at = at;
      }
      if (op.paused === false && workout.paused_at) {
        patch.paused_at = null;
        patch.paused_seconds = workout.paused_seconds + Math.max(0, secondsBetween(workout.paused_at, at));
      }
      if (op.rest !== undefined) {
        patch.rest_started_at = op.rest ? new Date(op.rest.startedAt) : null;
        patch.rest_ends_at = op.rest ? new Date(op.rest.endsAt) : null;
        if (op.rest && patch.rest_ends_at! < patch.rest_started_at!) {
          return yield* Effect.fail(new BadRequestError({ message: 'Rest cannot end before it starts' }));
        }
      }
      return patch;
    });
  }

  private applyOp(
    trx: KondisTransaction,
    userId: string,
    workoutId: string,
    blockIds: Set<string>,
    op: Exclude<WorkoutOpDto, { type: 'workout.update' }>,
  ): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const at = new Date(op.at);
      switch (op.type) {
        case 'block.upsert': {
          yield* this.requireExercises(userId, [op.exerciseId], trx);
          const written = yield* this.strength.upsertBlock(trx, {
            id: op.id,
            workout_id: workoutId,
            exercise_id: op.exerciseId,
            position: op.position,
            superset_key: op.supersetKey,
            rest_seconds: op.restSeconds,
            note: op.note,
            client_updated_at: at,
          });
          if (written) {
            blockIds.add(op.id);
          }
          return;
        }
        case 'block.delete': {
          yield* this.strength.deleteBlock(trx, workoutId, op.id);
          blockIds.delete(op.id);
          return;
        }
        case 'set.upsert': {
          if (!blockIds.has(op.blockId)) {
            // The block was deleted by a newer edit, or never belonged to this workout. Either way the set has nowhere to go.
            return;
          }
          yield* this.strength.upsertSet(trx, {
            id: op.id,
            block_id: op.blockId,
            position: op.position,
            kind: op.kind,
            weight_kg: op.weightKg,
            entered_unit: op.enteredUnit,
            reps: op.reps,
            duration_seconds: op.durationSeconds,
            distance_m: op.distanceM,
            rpe: op.rpe,
            rir: op.rir,
            failed: op.failed,
            max_reps: op.maxReps,
            note: op.note,
            completed_at: op.completedAt === null ? null : new Date(op.completedAt),
            target_weight_kg: op.targetWeightKg,
            target_reps: op.targetReps,
            target_rpe: op.targetRpe,
            client_updated_at: at,
          });
          return;
        }
        case 'set.delete': {
          yield* this.strength.deleteSet(trx, workoutId, op.id);
          return;
        }
      }
    });
  }

  /**
   * Rewrites the follower-facing row. Returns the event to send after commit, or undefined when
   * followers would see nothing new or the lifter does not share workouts.
   */
  private refreshLive(
    trx: KondisTransaction,
    userId: string,
    { workout, blocks, sets }: WorkoutState,
    known?: {
      preferences: StrengthPreferencesDto;
      records: ReturnType<typeof findWorkoutRecords<StrengthSet>>;
      exercises: ExerciseDetails;
    },
    force = false,
  ): Effect.Effect<LiveStrengthEvent | undefined, AppError> {
    return Effect.gen(this, function* () {
      if (!workout.live_activity_id) {
        return;
      }
      const ordered = orderSets(blocks, sets);
      const preferences = known?.preferences ?? (yield* this.getPreferences(userId, trx));
      const exercises = known?.exercises ?? (yield* this.exerciseDetails(trx, userId, exerciseOrder(blocks)));
      const progress = buildLiveProgress({
        workout,
        blocks,
        ordered,
        exercises: new Map(
          [...exercises].map(([id, { name, equipment, bar_kg }]) => [
            id,
            { name, equipment, barKg: equipment === 'barbell' ? (bar_kg ?? preferences.barKg) : null },
          ]),
        ),
        records: known?.records ?? (yield* this.findRecords(workout, ordered, preferences.e1rmFormula, trx)),
      });
      const status =
        workout.status === 'finished'
          ? 'ended'
          : workout.status === 'discarded'
            ? 'discarded'
            : workout.paused_at
              ? 'paused'
              : 'recording';
      const elapsedSeconds = activeSeconds(
        workout.started_at,
        workout.ended_at ?? new Date(),
        workout.paused_seconds,
        workout.paused_at,
      );
      const before = yield* this.strength.getLiveProgress(trx, workout.live_activity_id!);
      yield* this.strength.setLiveProgress(trx, workout.live_activity_id!, { status, elapsedSeconds, progress });
      // The finished activity reaches followers anyway, through the normal activity visibility.
      if (!preferences.shareLive) {
        return;
      }
      if (!force && before && before.status === status && stableJson(before.progress) === stableJson(progress)) {
        return;
      }
      return {
        id: workout.live_activity_id,
        status,
        startedAt: iso(workout.started_at),
        activityId: workout.activity_id,
        progress,
      };
    });
  }

  private announce(userId: string, workout: StrengthWorkout, live?: LiveStrengthEvent): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      yield* this.eventRepository.emit('StrengthWorkoutUpdated', userId, {
        id: workout.id,
        status: workout.status,
        revision: workout.revision,
      });
      if (live) {
        yield* this.eventRepository.emit('LiveStrengthUpdated', userId, live);
      }
    });
  }

  private loadState(
    executor: KondisExecutor | undefined,
    workout: StrengthWorkout,
  ): Effect.Effect<WorkoutState, AppError> {
    return Effect.all([
      this.strength.listBlocks(workout.id, executor),
      this.strength.listSets(workout.id, executor),
    ]).pipe(Effect.map(([blocks, sets]) => ({ workout, blocks, sets })));
  }

  private withContext(userId: string, workout: StrengthWorkout): Effect.Effect<WorkoutWithContextDto, AppError> {
    return Effect.gen(this, function* () {
      const preferences = yield* this.getPreferences(userId);
      const state = yield* this.loadState(undefined, workout);
      const exerciseIds = [...new Set(state.blocks.map((block) => block.exercise_id))];
      const [exercises, previous, bests] = yield* Effect.all(
        [
          this.strength.getExercises(userId, exerciseIds),
          this.strength.listPreviousSessions(userId, exerciseIds, workout.id),
          this.historyBests(userId, exerciseIds, preferences.e1rmFormula, workout.id),
        ],
        { concurrency: 'unbounded' },
      );
      const records = yield* this.workoutRecords(workout, state, bests, preferences.e1rmFormula);
      return {
        workout: this.toWorkoutDto(state, records),
        context: {
          exercises: exercises.map((row) => this.toExercise(row)),
          previous: this.toPreviousSessions(previous),
          bests: this.toBestsDtos(exerciseIds, bests),
          preferences,
        },
      };
    });
  }

  /**
  Stored records for a finished workout; for one in progress, the records its checked sets would set.
  */
  private workoutRecords(
    workout: StrengthWorkout,
    state: WorkoutState,
    bests: ReadonlyMap<string, ExerciseBests>,
    formula: E1rmFormula,
  ): Effect.Effect<WorkoutRecordDto[], AppError> {
    if (workout.status === 'finished') {
      return this.strength
        .listWorkoutRecords(workout.id)
        .pipe(Effect.map((rows) => rows.map((row) => this.toRecordDto(row))));
    }
    const ordered = orderSets(state.blocks, state.sets);
    return Effect.succeed(
      findWorkoutRecords(ordered, bests, formula).map(({ set, exerciseId, record }) => ({
        setId: set.id,
        exerciseId,
        kind: record.kind,
        value: record.value,
        previousValue: record.previousValue,
        weightKg: set.weight_kg!,
        reps: set.reps!,
      })),
    );
  }

  private recordsBySet(workout: StrengthWorkout, ordered: OrderedSet<StrengthSet>[], formula: E1rmFormula) {
    return Effect.gen(this, function* () {
      const bySet = new Map<string, WorkoutRecordDto['kind'][]>();
      const add = (setId: string, kind: WorkoutRecordDto['kind']) =>
        bySet.set(setId, [...(bySet.get(setId) ?? []), kind]);
      if (workout.status === 'finished') {
        for (const row of yield* this.strength.listWorkoutRecords(workout.id)) {
          add(row.set_id, row.kind);
        }
        return bySet;
      }
      for (const { set, record } of yield* this.findRecords(workout, ordered, formula)) {
        add(set.id, record.kind);
      }
      return bySet;
    });
  }

  /**
  The bests of these exercises over the user's finished workouts. An exercise without any is left out.
  */
  private historyBests(
    userId: string,
    exerciseIds: readonly string[],
    formula: E1rmFormula,
    excludeWorkoutId?: string,
    executor?: KondisExecutor,
  ): Effect.Effect<Map<string, ExerciseBests>, AppError> {
    return this.strength.listBestSets(userId, exerciseIds, formula, excludeWorkoutId, executor).pipe(
      Effect.map((sets) =>
        buildBests(
          sets.map((set) => ({
            exerciseId: set.exercise_id,
            weightKg: set.weight_kg,
            reps: set.reps,
            kind: 'working',
            failed: false,
            completed: true,
          })),
          formula,
        ),
      ),
    );
  }

  /**
  The records a workout's checked sets set against the finished workouts. Reads the history only of the lifts with a
  set that counts.
  */
  private findRecords(
    workout: Pick<StrengthWorkout, 'id' | 'user_id'>,
    ordered: readonly OrderedSet<StrengthSet>[],
    formula: E1rmFormula,
    executor?: KondisExecutor,
  ) {
    const lifted = new Set(ordered.filter((set) => countsForRecords(toRecordSet(set))).map((set) => set.exerciseId));
    return this.historyBests(workout.user_id, [...lifted], formula, workout.id, executor).pipe(
      Effect.map((bests) => findWorkoutRecords(ordered, bests, formula)),
    );
  }

  private exerciseNames(
    trx: KondisTransaction,
    userId: string,
    ids: readonly string[],
  ): Effect.Effect<Map<string, string>, AppError> {
    return this.exerciseDetails(trx, userId, ids).pipe(Effect.map(namesOf));
  }

  private exerciseDetails(
    trx: KondisTransaction,
    userId: string,
    ids: readonly string[],
  ): Effect.Effect<ExerciseDetails, AppError> {
    return this.strength
      .getExerciseNames(userId, ids, trx)
      .pipe(Effect.map((exercises) => new Map(exercises.map((exercise) => [exercise.id, exercise]))));
  }

  /**
  Blocks and sets to start a workout with: a routine's plan, or the sets of a past workout.
  */
  private seedFor(userId: string, input: WorkoutCreateDto) {
    return Effect.gen(this, function* () {
      const blocks: Omit<StrengthBlock, 'workout_id'>[] = [];
      const sets: StrengthSet[] = [];
      const at = new Date(input.startedAt);
      let name: string | undefined;
      if (input.routineId) {
        const routine = yield* this.strength.getRoutine(userId, input.routineId!);
        if (!routine) {
          return yield* Effect.fail(new NotFoundError({ message: 'Routine not found' }));
        }
        yield* this.requireExercises(
          userId,
          routine.plan.blocks.map((block) => block.exerciseId),
        );
        name = routine.name;
        // A routine's targets read in the lifter's own units until a set says otherwise.
        const owner = yield* this.userRepository.findById(userId);
        const unit = owner?.unit_system === UnitSystem.Imperial ? 'lb' : 'kg';
        for (const [blockIndex, planned] of routine.plan.blocks.entries()) {
          const blockId = crypto.randomUUID();
          blocks.push({
            id: blockId,
            exercise_id: planned.exerciseId,
            position: blockIndex + 1,
            superset_key: planned.supersetKey,
            rest_seconds: planned.restSeconds,
            note: planned.note,
            client_updated_at: at,
          });
          for (const [setIndex, set] of planned.sets.entries()) {
            sets.push(
              newSet(blockId, setIndex + 1, at, {
                kind: set.kind,
                target_reps: set.targetReps,
                target_weight_kg: set.targetWeightKg,
                target_rpe: set.targetRpe,
                entered_unit: unit,
              }),
            );
          }
        }
      } else if (input.repeatWorkoutId) {
        const rows = yield* this.strength.listWorkoutSessions(userId, input.repeatWorkoutId!);
        if (rows.length === 0) {
          return yield* Effect.fail(new NotFoundError({ message: 'Workout to repeat not found' }));
        }
        const newIds = new Map<string, string>();
        for (const row of rows) {
          let blockId = newIds.get(row.block_id);
          if (!blockId) {
            blockId = crypto.randomUUID();
            newIds.set(row.block_id, blockId);
            blocks.push({
              id: blockId,
              exercise_id: row.exercise_id,
              position: blocks.length + 1,
              superset_key: row.superset_key,
              rest_seconds: row.rest_seconds,
              note: row.note,
              client_updated_at: at,
            });
          }
          sets.push(
            newSet(blockId, sets.filter((set) => set.block_id === blockId).length + 1, at, {
              kind: row.kind,
              target_reps: row.reps,
              target_weight_kg: row.weight_kg,
              // The effort last time is the effort to aim for, read as RPE when it was logged as RIR.
              target_rpe: row.rpe ?? (row.rir === null ? null : Math.max(1, 10 - row.rir)),
              entered_unit: row.entered_unit,
            }),
          );
        }
      }
      return { name, blocks, sets };
    });
  }

  private requireWorkout(userId: string, id: string): Effect.Effect<StrengthWorkout, AppError> {
    return this.strength
      .getWorkout(id, userId)
      .pipe(
        Effect.flatMap((workout) =>
          workout ? Effect.succeed(workout) : Effect.fail(new NotFoundError({ message: 'Workout not found' })),
        ),
      );
  }

  private requireExercises(userId: string, ids: string[], executor?: KondisExecutor): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const unique = [...new Set(ids)];
      const found = yield* this.strength.getExerciseNames(userId, unique, executor);
      if (found.length !== unique.length) {
        return yield* Effect.fail(new BadRequestError({ message: 'Unknown exercise' }));
      }
    });
  }

  private getExerciseDto(userId: string, id: string): Effect.Effect<ExerciseDto, AppError> {
    return this.strength
      .getExercise(userId, id)
      .pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(this.toExercise(row))
            : Effect.fail(new NotFoundError({ message: 'Exercise not found' })),
        ),
      );
  }

  private alreadyActive(activeWorkoutId: string | null) {
    return new ConflictError({
      message: 'Finish or discard the workout in progress first',
      details: { activeWorkoutId },
    });
  }

  private toPreferences(row: StrengthPreference | undefined): StrengthPreferencesDto {
    if (!row) {
      return DEFAULT_PREFERENCES;
    }
    return {
      defaultRestSeconds: row.default_rest_seconds,
      restTimer: row.rest_timer,
      autoStartRest: row.auto_start_rest,
      barKg: row.bar_kg,
      collarKg: row.collar_kg,
      plates: row.plates,
      gyms: row.gyms.length > 0 ? row.gyms : defaultGyms(row.bar_kg, row.collar_kg, row.plates),
      e1rmFormula: row.e1rm_formula,
      shareLive: row.share_live,
      keepScreenOn: row.keep_screen_on,
    };
  }

  private toExercise(row: ExerciseRow): ExerciseDto {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      equipment: row.equipment,
      measure: row.measure,
      category: row.category,
      unilateral: row.unilateral,
      custom: row.user_id !== null,
      archived: row.archived_at !== null,
      useCount: row.use_count,
      preference: row.has_preference
        ? {
            restSeconds: row.rest_seconds,
            incrementKg: row.increment_kg,
            barKg: row.bar_kg,
            effort: row.effort ?? 'none',
            warmupScheme: row.warmup_scheme,
            stickyNote: row.sticky_note,
          }
        : null,
    };
  }

  private toWorkoutDto(state: WorkoutState, records: WorkoutRecordDto[]): StrengthWorkoutDto {
    const { workout } = state;
    const blocks = [...state.blocks].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    return {
      id: workout.id,
      name: workout.name,
      status: workout.status,
      startedAt: iso(workout.started_at),
      endedAt: isoOrNull(workout.ended_at),
      pausedAt: isoOrNull(workout.paused_at),
      pausedSeconds: workout.paused_seconds,
      restStartedAt: isoOrNull(workout.rest_started_at),
      restEndsAt: isoOrNull(workout.rest_ends_at),
      routineId: workout.routine_id,
      liveActivityId: workout.live_activity_id,
      activityId: workout.activity_id,
      bodyweightKg: workout.bodyweight_kg,
      feeling: workout.feeling,
      sleep: workout.sleep,
      calories: workout.calories,
      stress: workout.stress,
      notes: workout.notes,
      timezoneOffsetMinutes: workout.timezone_offset_minutes,
      location: workoutLocation(workout),
      revision: workout.revision,
      summary: workout.summary,
      blocks: blocks.map((block) => ({
        id: block.id,
        position: block.position,
        exerciseId: block.exercise_id,
        supersetKey: block.superset_key,
        restSeconds: block.rest_seconds,
        note: block.note,
        sets: state.sets
          .filter((set) => set.block_id === block.id)
          .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
          .map((set) => ({
            id: set.id,
            position: set.position,
            kind: set.kind,
            weightKg: set.weight_kg,
            enteredUnit: set.entered_unit,
            reps: set.reps,
            durationSeconds: set.duration_seconds,
            distanceM: set.distance_m,
            rpe: set.rpe,
            rir: set.rir,
            failed: set.failed,
            maxReps: set.max_reps,
            completedAt: isoOrNull(set.completed_at),
            targetWeightKg: set.target_weight_kg,
            targetReps: set.target_reps,
            targetRpe: set.target_rpe,
            note: set.note,
          })),
      })),
      records,
    };
  }

  private toRecordDto(row: {
    set_id: string;
    exercise_id: string;
    kind: WorkoutRecordDto['kind'];
    value: number;
    previous_value: number | null;
    weight_kg: number;
    reps: number;
  }): WorkoutRecordDto {
    return {
      setId: row.set_id,
      exerciseId: row.exercise_id,
      kind: row.kind,
      value: row.value,
      previousValue: row.previous_value,
      weightKg: row.weight_kg,
      reps: row.reps,
    };
  }

  /**
  Groups history sets into sessions, one per exercise per workout, in the order given.
  */
  private toPreviousSessions(sets: HistorySet[]): PreviousSessionDto[] {
    const sessions = new Map<string, PreviousSessionDto>();
    for (const set of sets) {
      const key = `${set.workout_id}:${set.exercise_id}`;
      let session = sessions.get(key);
      if (!session) {
        session = { exerciseId: set.exercise_id, workoutId: set.workout_id, startedAt: iso(set.started_at), sets: [] };
        sessions.set(key, session);
      }
      session.sets.push({
        kind: set.kind,
        weightKg: set.weight_kg,
        enteredUnit: set.entered_unit,
        reps: set.reps,
        durationSeconds: set.duration_seconds,
        distanceM: set.distance_m,
        rpe: set.rpe,
        rir: set.rir,
        failed: set.failed,
      });
    }
    // TypeScript's configured lib does not expose Iterator#toArray yet.
    // eslint-disable-next-line unicorn/prefer-iterator-to-array
    return [...sessions.values()];
  }

  private toBestsDtos(exerciseIds: string[], bests: ReadonlyMap<string, ExerciseBests>): ExerciseBestsDto[] {
    return exerciseIds.map((exerciseId) => ({ exerciseId, ...(bests.get(exerciseId) ?? emptyBests()) }));
  }

  private toRoutine(row: Awaited<ReturnType<StrengthRepository['listRoutines']>>[number]): RoutineDto {
    return {
      id: row.id,
      name: row.name,
      notes: row.notes,
      position: row.position,
      plan: row.plan,
      lastUsedAt: isoOrNull(row.last_used_at),
    };
  }
}

/**
jsonb does not keep key order, so compare with keys sorted.
*/
const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );

type RecordRow = Awaited<ReturnType<StrengthRepository['listUserRecords']>>[number];

/**
Equal for the same records in any order.
*/
const recordsKey = (records: readonly Omit<RecordRow, 'id'>[] = []): string =>
  records
    .map((record) =>
      [
        record.set_id,
        record.kind,
        record.exercise_id,
        record.value,
        record.previous_value,
        record.weight_kg,
        record.reps,
        new Date(record.achieved_at).getTime(),
      ].join('|'),
    )
    .toSorted()
    .join('\n');

const secondsBetween = (from: Date | string, to: Date | string) =>
  Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000);

type ExerciseDetails = Map<string, Awaited<ReturnType<StrengthRepository['getExerciseNames']>>[number]>;

const namesOf = (exercises: ExerciseDetails) => new Map([...exercises].map(([id, { name }]) => [id, name]));

const emptyProgress = (workoutId: string, workoutName: string): LiveStrengthProgress => ({
  workoutId,
  workoutName,
  pausedSeconds: 0,
  pausedAt: null,
  lastSet: null,
  setsDone: 0,
  setsPlanned: 0,
  volumeKg: 0,
  exercises: [],
  records: [],
});

const newSet = (
  blockId: string,
  position: number,
  at: Date,
  values: Partial<StrengthSet> & Pick<StrengthSet, 'kind'>,
): StrengthSet => ({
  id: crypto.randomUUID(),
  block_id: blockId,
  position,
  weight_kg: null,
  entered_unit: 'kg',
  reps: null,
  duration_seconds: null,
  distance_m: null,
  rpe: null,
  rir: null,
  failed: false,
  max_reps: false,
  note: null,
  completed_at: null,
  target_weight_kg: null,
  target_reps: null,
  target_rpe: null,
  client_updated_at: at,
  ...values,
});

const encodeCursor = (startedAt: Date, id: string) => `${startedAt.toISOString()}_${id}`;

const decodeCursor = (cursor: string): { startedAt: Date; id: string } | undefined => {
  const [startedAt, id] = cursor.split('_', 2);
  const date = new Date(startedAt ?? '');
  return z.uuid().safeParse(id).success && !Number.isNaN(date.getTime()) ? { startedAt: date, id: id! } : undefined;
};
