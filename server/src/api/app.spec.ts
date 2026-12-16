import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createOpenApiDocument } from 'src/api/app';
import { TooManyRequestsError } from 'src/errors';
import { apiAuthHeaders, newApiDependencies, newApiUsers } from 'test/api';

const findNoUser = (_id: string) => Promise.resolve(undefined);
const listNoUsers = () => Promise.resolve([]);
const operationMethods = new Set(['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace']);
const expectedOperations = [
  'GET /ping ServerController_ping',
  'GET /capabilities CapabilitiesController_get',
  'POST /upload/activity UploadController_uploadActivity',
  'GET /uploads/{uploadId} UploadController_getUpload',
  'GET /uploads UploadController_findUploads',
  'POST /upload/strava/imports TakeoutImportController_create',
  'POST /upload/strava/imports/{id}/scan TakeoutImportController_scan',
  'POST /upload/strava/imports/{id}/activities TakeoutImportController_uploadActivity',
  'POST /upload/strava/imports/{id}/manual-activities TakeoutImportController_submitManual',
  'POST /upload/strava/imports/{id}/photos TakeoutImportController_uploadPhoto',
  'POST /upload/strava/imports/{id}/items/fail TakeoutImportController_failItem',
  'POST /upload/strava/imports/{id}/finalize TakeoutImportController_finalize',
  'POST /upload/strava/imports/{id}/cancel TakeoutImportController_cancel',
  'GET /upload/strava/imports/{id} TakeoutImportController_getStatus',
  'GET /jobs JobController_getAllJobStatus',
  'POST /jobs JobController_createJob',
  'GET /jobs/history JobController_getJobHistory',
  'PUT /jobs/{name} JobController_runQueueCommand',
  'GET /live-activities LiveActivityController_list',
  'POST /live-activities LiveActivityController_create',
  'GET /live-activities/shared/{token} LiveActivityController_getShared',
  'GET /live-activities/{id} LiveActivityController_get',
  'PATCH /live-activities/{id} LiveActivityController_update',
  'DELETE /live-activities/{id} LiveActivityController_discard',
  'POST /live-activities/{id}/points LiveActivityController_points',
  'POST /live-activities/{id}/share LiveActivityController_share',
  'DELETE /live-activities/{id}/share LiveActivityController_revokeShare',
  'GET /strength/preferences StrengthController_getPreferences',
  'GET /strength/exercises StrengthController_listExercises',
  'GET /strength/bests StrengthController_listBests',
  'GET /strength/exercises/{id} StrengthController_getExercise',
  'GET /strength/exercises/{id}/context StrengthController_getExerciseContext',
  'GET /strength/workouts StrengthController_listWorkouts',
  'GET /strength/workouts/active StrengthController_getActive',
  'GET /strength/workouts/{id} StrengthController_get',
  'GET /strength/workouts/{id}/live StrengthController_getLive',
  'GET /strength/routines StrengthController_listRoutines',
  'PATCH /strength/workouts/{id} StrengthController_editFinished',
  'POST /strength/import/strengthlog StrengthController_importStrengthLog',
  'GET /strength/import/strengthlog/{id} StrengthController_getStrengthLogImport',
  'PATCH /strength/preferences StrengthController_updatePreferences',
  'POST /strength/exercises StrengthController_createExercise',
  'PATCH /strength/exercises/{id} StrengthController_updateExercise',
  'PATCH /strength/exercises/{id}/preference StrengthController_updateExercisePreference',
  'POST /strength/workouts StrengthController_start',
  'POST /strength/workouts/{id}/ops StrengthController_applyOps',
  'POST /strength/workouts/{id}/finish StrengthController_finish',
  'DELETE /strength/workouts/{id} StrengthController_discard',
  'POST /strength/routines StrengthController_createRoutine',
  'PUT /strength/routines/{id} StrengthController_updateRoutine',
  'DELETE /strength/routines/{id} StrengthController_deleteRoutine',
  'GET /activities ActivityController_listRecent',
  'GET /activities/types ActivityController_listTypes',
  'GET /activities/tags ActivityController_listTags',
  'GET /activities/best-efforts/{sport}/{type} ActivityController_listBestEfforts',
  'GET /activities/{id} ActivityController_getById',
  'PUT /activities/{id} ActivityController_updateById',
  'DELETE /activities/{id} ActivityController_deleteById',
  'GET /activities/{id}/matched-routes ActivityController_listMatchedRoutes',
  'POST /activities ActivityController_create',
  'POST /activities/{id}/images ActivityImageController_upload',
  'GET /activities/{id}/images ActivityImageController_list',
  'PATCH /activities/{activityId}/images/{imageId} ActivityImageController_update',
  'DELETE /activities/{activityId}/images/{imageId} ActivityImageController_delete',
  'GET /activity-images/{imageId}/{variant} ActivityImageController_file',
  'GET /auth/capabilities AuthController_capabilities',
  'GET /auth/setup AuthController_setupStatus',
  'POST /auth/setup AuthController_setup',
  'POST /auth/setup/verify AuthController_verifySetupToken',
  'POST /auth/setup/validate AuthController_validateSetupTicket',
  'POST /auth/login AuthController_login',
  'POST /auth/register AuthController_register',
  'GET /auth/me AuthController_me',
  'POST /auth/logout AuthController_logout',
  'POST /auth/activity-events-ticket AuthController_activityEventsTicket',
  'POST /auth/job-events-ticket AuthController_jobEventsTicket',
  'GET /users UserController_list',
  'POST /users UserController_create',
  'PATCH /users/me UserController_updateMe',
  'POST /users/me/avatar UserController_uploadAvatar',
  'DELETE /users/me/avatar UserController_deleteAvatar',
  'GET /users/{id}/avatar UserController_avatarFile',
  'GET /people SocialController_people',
  'GET /people/{id} SocialController_person',
  'GET /people/{id}/activities SocialController_activities',
  'GET /people/{id}/activities/totals SocialController_activityTotals',
  'GET /people/{id}/records SocialController_records',
  'POST /people/{id}/follow-request SocialController_send',
  'DELETE /people/{id}/follow-request SocialController_cancel',
  'DELETE /people/{id}/follow SocialController_unfollow',
  'PUT /people/{id}/block SocialController_block',
  'DELETE /people/{id}/block SocialController_unblock',
  'GET /follow-requests SocialController_requests',
  'POST /follow-requests/{id}/accept SocialController_accept',
  'DELETE /follow-requests/{id} SocialController_ignore',
  'GET /feed SocialController_feed',
  'PUT /activities/{id}/like SocialController_like',
  'DELETE /activities/{id}/like SocialController_unlike',
  'GET /activities/{id}/likes SocialController_likers',
  'GET /notifications SocialController_notifications',
  'PATCH /notifications/read SocialController_markNotificationsRead',
  'GET /activities/{id}/comments SocialController_comments',
  'POST /activities/{id}/comments SocialController_comment',
  'PATCH /activities/{activityId}/comments/{commentId} SocialController_updateComment',
  'DELETE /activities/{activityId}/comments/{commentId} SocialController_deleteComment',
] as const;

describe('API application', () => {
  it('serves the health check', async () => {
    const ping = vi.fn(() => ({ status: 'pong' }));
    const findById = vi.fn(findNoUser);
    const response = await createApiApp(
      newApiDependencies({ server: { ping }, users: { all: listNoUsers, findById } }),
    ).request('/ping');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'pong' });
    expect(ping).toHaveBeenCalledOnce();
    expect(findById).not.toHaveBeenCalled();
  });

  it('uses the existing internal error response shape', async () => {
    const error = new Error('test failure');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await createApiApp(
      newApiDependencies({
        server: {
          ping: () => {
            throw error;
          },
        },
        users: { all: listNoUsers, findById: vi.fn(findNoUser) },
      }),
    ).request('/ping');

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ statusCode: 500, message: 'Internal server error' });
    expect(consoleError).toHaveBeenCalledWith(error);
    consoleError.mockRestore();
  });

  it('returns the standard JSON error shape for an unknown route', async () => {
    const response = await createApiApp(newApiDependencies({ users: newApiUsers() })).request('/missing', {
      headers: apiAuthHeaders(),
    });

    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(await response.json()).toEqual({ statusCode: 404, message: 'Not Found' });
  });

  it('preserves Retry-After on rate-limited responses', async () => {
    const response = await createApiApp(
      newApiDependencies({
        auth: {
          createActivityEventsTicket: () =>
            Promise.reject(
              new TooManyRequestsError({ message: 'Too many event ticket attempts', retryAfterSeconds: 42 }),
            ),
        },
      }),
    ).request('/auth/activity-events-ticket', {
      method: 'POST',
      headers: apiAuthHeaders(),
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('42');
  });

  it('preserves the ping operation contract', () => {
    const document = createOpenApiDocument(
      createApiApp(
        newApiDependencies({
          server: { ping: () => ({ status: 'pong' }) },
          users: { all: listNoUsers, findById: vi.fn(findNoUser) },
        }),
      ),
    );

    expect(document.paths['/ping']?.get).toMatchObject({
      operationId: 'ServerController_ping',
      parameters: [],
      summary: 'Health check endpoint',
      tags: ['server'],
      responses: {
        200: {
          description: 'The API is reachable',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PingResponseDto_Output' },
            },
          },
        },
      },
    });
  });

  it('preserves the complete path, method, and operation id contract', () => {
    const document = createOpenApiDocument(createApiApp(newApiDependencies()));
    const operations = Object.entries(document.paths)
      .flatMap(([path, pathItem]) =>
        Object.entries(pathItem ?? {})
          .filter(([method]) => operationMethods.has(method))
          .map(
            ([method, operation]) =>
              `${method.toUpperCase()} ${path} ${(operation as { operationId?: string }).operationId}`,
          ),
      )
      .toSorted();

    expect(operations).toEqual(expectedOperations.toSorted());
  });
});
