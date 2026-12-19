import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';

import type { Context } from 'hono';
import { canReadLocation, type ApiEnv } from 'src/api/auth';
import { jsonBodyLimit, jsonBodyMiddleware } from 'src/api/validation';
import {
  ActiveWorkoutSchema,
  ExerciseContextSchema,
  ExerciseCreateSchema,
  ExerciseDetailSchema,
  ExerciseListQuerySchema,
  ExerciseListSchema,
  ExercisePreferenceUpdateSchema,
  ExerciseSchema,
  ExerciseUpdateSchema,
  LiveWorkoutViewSchema,
  RoutineInputSchema,
  RoutineListSchema,
  RoutineSchema,
  StrengthBestsSchema,
  StrengthPreferencesSchema,
  StrengthPreferencesUpdateSchema,
  WorkoutCreateSchema,
  WorkoutEditSchema,
  WorkoutFinishSchema,
  WorkoutListQuerySchema,
  WorkoutListSchema,
  WorkoutOpsResultSchema,
  WorkoutOpsSchema,
  WorkoutWithContextSchema,
} from 'src/dtos/strength.dto';
import type { PromiseService } from 'src/effect';
import type { StrengthService } from 'src/services/strength.service';
import { MAX_STRENGTHLOG_CSV_LENGTH } from 'src/strength/strengthlog-import';

export type StrengthRouteService = Pick<
  PromiseService<StrengthService>,
  | 'applyOps'
  | 'createExercise'
  | 'createRoutine'
  | 'deleteRoutine'
  | 'discard'
  | 'editFinished'
  | 'finish'
  | 'get'
  | 'getActive'
  | 'getExerciseContext'
  | 'getExerciseDetail'
  | 'getLiveView'
  | 'getPreferences'
  | 'getStrengthLogImport'
  | 'listBests'
  | 'listExercises'
  | 'listRoutines'
  | 'listWorkouts'
  | 'profileBests'
  | 'queueStrengthLogImport'
  | 'start'
  | 'updateExercise'
  | 'updateExercisePreference'
  | 'updatePreferences'
  | 'updateRoutine'
>;

export type StrengthReadService = Pick<
  StrengthRouteService,
  | 'get'
  | 'getActive'
  | 'getExerciseContext'
  | 'getExerciseDetail'
  | 'getLiveView'
  | 'getPreferences'
  | 'listBests'
  | 'listExercises'
  | 'listRoutines'
  | 'listWorkouts'
  | 'profileBests'
>;

const tags = ['strength'];
const idParams = z.object({ id: z.uuid() });
const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });
const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: json(schema) });
// A StrengthLog CSV as long as the import takes, sent as JSON: each character may take up to six bytes there.
const STRENGTHLOG_BODY_LIMIT_BYTES = 6 * MAX_STRENGTHLOG_CSV_LENGTH + 1024;

const preferencesResponse = StrengthPreferencesSchema.openapi('StrengthPreferencesDto_Output');
const exerciseResponse = ExerciseSchema.openapi('ExerciseDto_Output');
const exerciseListResponse = ExerciseListSchema.openapi('ExerciseListDto_Output');
const exerciseDetailResponse = ExerciseDetailSchema.openapi('ExerciseDetailDto_Output');
const bestsResponse = StrengthBestsSchema.openapi('StrengthBestsDto_Output');
const exerciseContextResponse = ExerciseContextSchema.openapi('ExerciseContextDto_Output');
const workoutResponse = WorkoutWithContextSchema.openapi('WorkoutWithContextDto_Output');
const activeResponse = ActiveWorkoutSchema.openapi('ActiveWorkoutDto_Output');
const workoutListResponse = WorkoutListSchema.openapi('WorkoutListDto_Output');
const opsResponse = WorkoutOpsResultSchema.openapi('WorkoutOpsResultDto_Output');
const liveResponse = LiveWorkoutViewSchema.openapi('LiveWorkoutViewDto_Output');
const routineResponse = RoutineSchema.openapi('RoutineDto_Output');
const routineListResponse = RoutineListSchema.openapi('RoutineListDto_Output');
const importResponse = z
  .object({ importId: z.uuid(), workouts: z.number().int().positive() })
  .openapi('StrengthLogImportResponse');
const importStatusResponse = z
  .object({
    importId: z.uuid(),
    status: z.enum(['processing', 'completed', 'failed']),
    total: z.number().int().nonnegative(),
    processed: z.number().int().nonnegative(),
    duplicates: z.number().int().nonnegative(),
  })
  .openapi('StrengthLogImportStatusDto_Output');

const getPreferencesRoute = createRoute({
  method: 'get',
  path: '/strength/preferences',
  operationId: 'StrengthController_getPreferences',
  responses: { 200: { description: 'Your strength training settings', content: json(preferencesResponse) } },
  tags,
});
const updatePreferencesRoute = createRoute({
  method: 'patch',
  path: '/strength/preferences',
  operationId: 'StrengthController_updatePreferences',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(StrengthPreferencesUpdateSchema.openapi('StrengthPreferencesUpdateDto')) },
  responses: { 200: { description: 'Updated settings', content: json(preferencesResponse) } },
  tags,
});
const listExercisesRoute = createRoute({
  method: 'get',
  path: '/strength/exercises',
  operationId: 'StrengthController_listExercises',
  request: { query: ExerciseListQuerySchema },
  responses: { 200: { description: 'Built-in exercises and your own', content: json(exerciseListResponse) } },
  tags,
});
const createExerciseRoute = createRoute({
  method: 'post',
  path: '/strength/exercises',
  operationId: 'StrengthController_createExercise',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(ExerciseCreateSchema.openapi('ExerciseCreateDto')) },
  responses: { 201: { description: 'Created exercise', content: json(exerciseResponse) } },
  tags,
});
const listBestsRoute = createRoute({
  method: 'get',
  path: '/strength/bests',
  operationId: 'StrengthController_listBests',
  responses: {
    200: {
      description: 'Your best estimated one-rep max and heaviest lift for each exercise',
      content: json(bestsResponse),
    },
  },
  tags,
});
const getExerciseRoute = createRoute({
  method: 'get',
  path: '/strength/exercises/{id}',
  operationId: 'StrengthController_getExercise',
  request: { params: idParams },
  responses: {
    200: { description: 'History, bests and records for an exercise', content: json(exerciseDetailResponse) },
  },
  tags,
});
const getExerciseContextRoute = createRoute({
  method: 'get',
  path: '/strength/exercises/{id}/context',
  operationId: 'StrengthController_getExerciseContext',
  request: { params: idParams },
  responses: {
    200: {
      description: 'Last session and bests, for adding the exercise to a workout',
      content: json(exerciseContextResponse),
    },
  },
  tags,
});
const updateExerciseRoute = createRoute({
  method: 'patch',
  path: '/strength/exercises/{id}',
  operationId: 'StrengthController_updateExercise',
  middleware: [jsonBodyMiddleware] as const,
  request: { params: idParams, body: body(ExerciseUpdateSchema.openapi('ExerciseUpdateDto')) },
  responses: { 200: { description: 'Updated exercise', content: json(exerciseResponse) } },
  tags,
});
const updateExercisePreferenceRoute = createRoute({
  method: 'patch',
  path: '/strength/exercises/{id}/preference',
  operationId: 'StrengthController_updateExercisePreference',
  middleware: [jsonBodyMiddleware] as const,
  request: { params: idParams, body: body(ExercisePreferenceUpdateSchema.openapi('ExercisePreferenceUpdateDto')) },
  responses: { 200: { description: 'Exercise with your updated settings', content: json(exerciseResponse) } },
  tags,
});
const listWorkoutsRoute = createRoute({
  method: 'get',
  path: '/strength/workouts',
  operationId: 'StrengthController_listWorkouts',
  request: { query: WorkoutListQuerySchema },
  responses: { 200: { description: 'Finished workouts, newest first', content: json(workoutListResponse) } },
  tags,
});
const activeWorkoutRoute = createRoute({
  method: 'get',
  path: '/strength/workouts/active',
  operationId: 'StrengthController_getActive',
  responses: { 200: { description: 'The workout in progress, if any', content: json(activeResponse) } },
  tags,
});
const startWorkoutRoute = createRoute({
  method: 'post',
  path: '/strength/workouts',
  operationId: 'StrengthController_start',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(WorkoutCreateSchema.openapi('WorkoutCreateDto')) },
  responses: {
    201: {
      description: 'Started workout. Fails with 409 while another one is in progress',
      content: json(workoutResponse),
    },
  },
  tags,
});
const getWorkoutRoute = createRoute({
  method: 'get',
  path: '/strength/workouts/{id}',
  operationId: 'StrengthController_get',
  request: { params: idParams },
  responses: { 200: { description: 'Workout with what the screen needs', content: json(workoutResponse) } },
  tags,
});
const opsRoute = createRoute({
  method: 'post',
  path: '/strength/workouts/{id}/ops',
  operationId: 'StrengthController_applyOps',
  middleware: [jsonBodyMiddleware] as const,
  request: { params: idParams, body: body(WorkoutOpsSchema.openapi('WorkoutOpsDto')) },
  responses: { 200: { description: 'Applied edits', content: json(opsResponse) } },
  tags,
});
const finishRoute = createRoute({
  method: 'post',
  path: '/strength/workouts/{id}/finish',
  operationId: 'StrengthController_finish',
  middleware: [jsonBodyMiddleware] as const,
  request: { params: idParams, body: body(WorkoutFinishSchema.openapi('WorkoutFinishDto')) },
  responses: { 200: { description: 'Finished workout and its records', content: json(workoutResponse) } },
  tags,
});
const editFinishedRoute = createRoute({
  method: 'patch',
  path: '/strength/workouts/{id}',
  operationId: 'StrengthController_editFinished',
  middleware: [jsonBodyMiddleware] as const,
  request: { params: idParams, body: body(WorkoutEditSchema.openapi('WorkoutEditDto')) },
  responses: { 200: { description: 'Updated workout and records', content: json(workoutResponse) } },
  tags,
});
const importRoute = createRoute({
  method: 'post',
  path: '/strength/import/strengthlog',
  operationId: 'StrengthController_importStrengthLog',
  middleware: [jsonBodyLimit(STRENGTHLOG_BODY_LIMIT_BYTES)] as const,
  request: {
    body: body(z.object({ csv: z.string().min(1).max(MAX_STRENGTHLOG_CSV_LENGTH) }).openapi('StrengthLogImportDto')),
  },
  responses: { 202: { description: 'StrengthLog workouts queued for import', content: json(importResponse) } },
  tags,
});
const importStatusRoute = createRoute({
  method: 'get',
  path: '/strength/import/strengthlog/{id}',
  operationId: 'StrengthController_getStrengthLogImport',
  request: { params: idParams },
  responses: { 200: { description: 'How far a StrengthLog import has come', content: json(importStatusResponse) } },
  tags,
});
const discardRoute = createRoute({
  method: 'delete',
  path: '/strength/workouts/{id}',
  operationId: 'StrengthController_discard',
  request: { params: idParams },
  responses: { 204: { description: 'Discarded the workout in progress' } },
  tags,
});
const liveRoute = createRoute({
  method: 'get',
  path: '/strength/workouts/{id}/live',
  operationId: 'StrengthController_getLive',
  request: { params: idParams },
  responses: { 200: { description: 'The workout as followers see it', content: json(liveResponse) } },
  tags,
});
const listRoutinesRoute = createRoute({
  method: 'get',
  path: '/strength/routines',
  operationId: 'StrengthController_listRoutines',
  responses: { 200: { description: 'Your routines', content: json(routineListResponse) } },
  tags,
});
const createRoutineRoute = createRoute({
  method: 'post',
  path: '/strength/routines',
  operationId: 'StrengthController_createRoutine',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(RoutineInputSchema.openapi('RoutineInputDto')) },
  responses: { 201: { description: 'Created routine', content: json(routineResponse) } },
  tags,
});
const updateRoutineRoute = createRoute({
  method: 'put',
  path: '/strength/routines/{id}',
  operationId: 'StrengthController_updateRoutine',
  middleware: [jsonBodyMiddleware] as const,
  request: { params: idParams, body: body(RoutineInputSchema.openapi('RoutineInputDto')) },
  responses: { 200: { description: 'Updated routine', content: json(routineResponse) } },
  tags,
});
const deleteRoutineRoute = createRoute({
  method: 'delete',
  path: '/strength/routines/{id}',
  operationId: 'StrengthController_deleteRoutine',
  request: { params: idParams },
  responses: { 204: { description: 'Deleted routine' } },
  tags,
});

export const registerStrengthReadRoutes = (app: OpenAPIHono<ApiEnv>, service: StrengthReadService): void => {
  app.openapi(getPreferencesRoute, async (c) =>
    c.json(preferencesResponse.parse(await service.getPreferences(c.get('user').id)), 200),
  );
  app.openapi(listExercisesRoute, async (c) =>
    c.json(exerciseListResponse.parse(await service.listExercises(c.get('user').id, c.req.valid('query').q)), 200),
  );
  app.openapi(listBestsRoute, async (c) => c.json(bestsResponse.parse(await service.listBests(c.get('user').id)), 200));
  app.openapi(getExerciseRoute, async (c) =>
    c.json(
      exerciseDetailResponse.parse(await service.getExerciseDetail(c.get('user').id, c.req.valid('param').id)),
      200,
    ),
  );
  app.openapi(getExerciseContextRoute, async (c) =>
    c.json(
      exerciseContextResponse.parse(await service.getExerciseContext(c.get('user').id, c.req.valid('param').id)),
      200,
    ),
  );
  app.openapi(listWorkoutsRoute, async (c) => {
    const { cursor, limit } = c.req.valid('query');
    return c.json(workoutListResponse.parse(await service.listWorkouts(c.get('user').id, cursor, limit)), 200);
  });
  // Registered before /{id} so "active" is never read as an id.
  app.openapi(activeWorkoutRoute, async (c) =>
    c.json(activeResponse.parse(await service.getActive(c.get('user').id)), 200),
  );
  app.openapi(getWorkoutRoute, async (c) =>
    c.json(workoutResponse.parse(await service.get(c.get('user').id, c.req.valid('param').id)), 200),
  );
  app.openapi(liveRoute, async (c) =>
    c.json(liveResponse.parse(await service.getLiveView(c.get('user').id, c.req.valid('param').id)), 200),
  );
  app.openapi(listRoutinesRoute, async (c) =>
    c.json(routineListResponse.parse(await service.listRoutines(c.get('user').id)), 200),
  );
};

const withoutHiddenLocation = <T extends { workout: object }>(context: Context<ApiEnv>, result: T): T =>
  canReadLocation(context) ? result : { ...result, workout: { ...result.workout, location: null } };

export const registerStrengthRoutes = (app: OpenAPIHono<ApiEnv>, service: StrengthRouteService): void => {
  registerStrengthReadRoutes(app, service);
  app.openapi(editFinishedRoute, async (c) =>
    c.json(
      workoutResponse.parse(
        withoutHiddenLocation(
          c,
          await service.editFinished(c.get('user').id, c.req.valid('param').id, c.req.valid('json')),
        ),
      ),
      200,
    ),
  );
  app.openapi(importRoute, async (c) =>
    c.json(importResponse.parse(await service.queueStrengthLogImport(c.get('user').id, c.req.valid('json').csv)), 202),
  );
  app.openapi(importStatusRoute, async (c) =>
    c.json(
      importStatusResponse.parse(await service.getStrengthLogImport(c.get('user').id, c.req.valid('param').id)),
      200,
    ),
  );
  app.openapi(updatePreferencesRoute, async (c) =>
    c.json(preferencesResponse.parse(await service.updatePreferences(c.get('user').id, c.req.valid('json'))), 200),
  );
  app.openapi(createExerciseRoute, async (c) =>
    c.json(exerciseResponse.parse(await service.createExercise(c.get('user').id, c.req.valid('json'))), 201),
  );
  app.openapi(updateExerciseRoute, async (c) =>
    c.json(
      exerciseResponse.parse(
        await service.updateExercise(c.get('user').id, c.req.valid('param').id, c.req.valid('json')),
      ),
      200,
    ),
  );
  app.openapi(updateExercisePreferenceRoute, async (c) =>
    c.json(
      exerciseResponse.parse(
        await service.updateExercisePreference(c.get('user').id, c.req.valid('param').id, c.req.valid('json')),
      ),
      200,
    ),
  );
  app.openapi(startWorkoutRoute, async (c) =>
    c.json(
      workoutResponse.parse(withoutHiddenLocation(c, await service.start(c.get('user').id, c.req.valid('json')))),
      201,
    ),
  );
  app.openapi(opsRoute, async (c) =>
    c.json(
      opsResponse.parse(await service.applyOps(c.get('user').id, c.req.valid('param').id, c.req.valid('json').ops)),
      200,
    ),
  );
  app.openapi(finishRoute, async (c) =>
    c.json(
      workoutResponse.parse(
        withoutHiddenLocation(c, await service.finish(c.get('user').id, c.req.valid('param').id, c.req.valid('json'))),
      ),
      200,
    ),
  );
  app.openapi(discardRoute, async (c) => {
    await service.discard(c.get('user').id, c.req.valid('param').id);
    return c.body(null, 204);
  });
  app.openapi(createRoutineRoute, async (c) =>
    c.json(routineResponse.parse(await service.createRoutine(c.get('user').id, c.req.valid('json'))), 201),
  );
  app.openapi(updateRoutineRoute, async (c) =>
    c.json(
      routineResponse.parse(
        await service.updateRoutine(c.get('user').id, c.req.valid('param').id, c.req.valid('json')),
      ),
      200,
    ),
  );
  app.openapi(deleteRoutineRoute, async (c) => {
    await service.deleteRoutine(c.get('user').id, c.req.valid('param').id);
    return c.body(null, 204);
  });
};
