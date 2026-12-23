import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createOpenApiDocument, type ApiDependencies } from 'src/api/app';
import type { ApiCredentialLookup } from 'src/api/auth';
import { ROUTE_SCOPES } from 'src/api/scopes';
import { ActivityType } from 'src/enum';
import { ForbiddenError, TooManyRequestsError } from 'src/errors';
import { SCOPES, type Scope } from 'src/mcp/context';
import type { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const findNoSession = (_token: string) => Promise.resolve(undefined);
const listNoUsers = () => Promise.resolve([]);
const operationMethods = new Set(['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace']);
const expectedOperations = [
  'GET /ping ServerController_ping',
  'GET /capabilities CapabilitiesController_get',
  'GET /exports ExportController_list',
  'POST /exports ExportController_create',
  'GET /exports/{id} ExportController_get',
  'DELETE /exports/{id} ExportController_delete',
  'GET /exports/{id}/parts/{index} ExportController_downloadPart',
  'POST /upload/activity UploadController_uploadActivity',
  'GET /uploads/{uploadId} UploadController_getUpload',
  'GET /uploads UploadController_findUploads',
  'POST /upload/strava/imports StravaImportController_create',
  'PUT /upload/strava/imports/{id}/archive StravaImportController_uploadChunk',
  'GET /upload/strava/imports StravaImportController_list',
  'POST /upload/strava/imports/{id}/cancel StravaImportController_cancel',
  'GET /upload/strava/imports/{id} StravaImportController_getStatus',
  'POST /upload/kondis/imports KondisImportController_create',
  'PUT /upload/kondis/imports/{id}/archive KondisImportController_uploadChunk',
  'GET /upload/kondis/imports KondisImportController_list',
  'POST /upload/kondis/imports/{id}/cancel KondisImportController_cancel',
  'GET /upload/kondis/imports/{id} KondisImportController_getStatus',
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
  'GET /activities/best-efforts ActivityController_listBestEffortRecords',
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
  'POST /activities/{id}/videos ActivityVideoController_create',
  'PUT /activities/{activityId}/videos/{videoId}/upload ActivityVideoController_uploadChunk',
  'GET /activities/{activityId}/videos/{videoId} ActivityVideoController_get',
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
  'GET /strava/connection StravaController_getConnection',
  'PUT /strava/application StravaController_saveApplication',
  'DELETE /strava/application StravaController_removeApplication',
  'POST /strava/authorize StravaController_authorize',
  'POST /strava/authorize/complete StravaController_completeAuthorization',
  'PUT /strava/session StravaController_saveSession',
  'DELETE /strava/session StravaController_removeSession',
  'GET /activities/{id}/strava StravaController_getExport',
  'POST /activities/{id}/strava StravaController_queueExport',
] as const;

describe('API application', () => {
  it('serves the health check', async () => {
    const ping = vi.fn(() => ({ status: 'pong' }));
    const findSession = vi.fn(findNoSession);
    const response = await createApiApp(
      newApiDependencies({ server: { ping }, sessions: { findSession }, users: { all: listNoUsers } }),
    ).request('/ping');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'pong' });
    expect(ping).toHaveBeenCalledOnce();
    expect(findSession).not.toHaveBeenCalled();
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
        users: { all: listNoUsers },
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
          users: { all: listNoUsers },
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

  it('names an existing operation in every route scope entry', () => {
    const document = createOpenApiDocument(createApiApp(newApiDependencies()));
    const operations = new Set(
      Object.entries(document.paths).flatMap(([path, pathItem]) =>
        Object.keys(pathItem ?? {}).map((method) => `${method.toUpperCase()} ${path}`),
      ),
    );

    expect(Object.keys(ROUTE_SCOPES).filter((operation) => !operations.has(operation))).toEqual([]);
  });

  it('declares session, API key and OAuth security on each operation', () => {
    const document = createOpenApiDocument(createApiApp(newApiDependencies()));

    expect(Object.keys(document.components?.securitySchemes ?? {})).toEqual(['session', 'apiKey', 'oauth2']);
    expect(document.paths['/upload/activity']?.post).toMatchObject({
      security: [{ session: [] }, { apiKey: [] }, { oauth2: ['activities:import'] }],
      'x-kondis-scopes': ['activities:import'],
    });
    expect(document.paths['/activities/{id}']?.delete).toMatchObject({
      security: [{ session: [] }, { apiKey: [] }, { oauth2: ['activities:delete'] }],
      'x-kondis-scopes': ['activities:delete'],
    });
    expect(document.paths['/jobs']?.get?.security).toEqual([{ session: [] }]);
    expect(document.paths['/auth/logout']?.post?.security).toEqual([{ session: [] }]);
    expect(document.paths['/ping']?.get?.security).toBeUndefined();
  });
});

describe('API application with API keys and OAuth tokens', () => {
  const KEY = `kondis_${'b'.repeat(64)}`;
  const CREDENTIAL_ID = '00000000-0000-4000-8000-0000000000c1';

  const createCredentialApp = (scopes: Scope[], overrides: Parameters<typeof newApiDependencies>[0] = {}) => {
    const authenticate = vi.fn((secret: string, _audience: string, _clientAddress?: string) =>
      Promise.resolve(
        secret === KEY
          ? { userId: TEST_API_USER.id, credentialId: CREDENTIAL_ID, scopes: new Set(scopes), user: TEST_API_USER }
          : undefined,
      ),
    );
    const consumeCredential = vi.fn((..._arguments: Parameters<RateLimitingRepository['consumeCredential']>) =>
      Promise.resolve(),
    );
    const credentials: ApiCredentialLookup = {
      keys: { authenticate },
      rateLimiting: { consumeCredential },
      audience: 'https://fitness.example/api/v1',
      clientAddress: () => '198.51.100.7',
    };
    const dependencies: ApiDependencies = {
      ...newApiDependencies({ users: newApiUsers(), ...overrides }),
      credentials,
    };
    return { app: createApiApp(dependencies), authenticate, consumeCredential };
  };
  const keyHeaders = { Authorization: `Bearer ${KEY}` };

  it('reads the profile with profile:read and checks the REST audience', async () => {
    const { app, authenticate, consumeCredential } = createCredentialApp(['profile:read']);

    const response = await app.request('/auth/me', { headers: keyHeaders });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: TEST_API_USER.id, email: TEST_API_USER.email });
    expect(authenticate).toHaveBeenCalledWith(KEY, 'https://fitness.example/api/v1', '198.51.100.7');
    expect(consumeCredential).toHaveBeenCalledExactlyOnceWith(
      CREDENTIAL_ID,
      { clientId: CREDENTIAL_ID, options: { label: 'ApiCredential', maxAttempts: 120, windowMs: 60_000 } },
      { clientId: TEST_API_USER.id, options: { label: 'ApiCredentialUser', maxAttempts: 240, windowMs: 60_000 } },
    );
  });

  it('answers 429 before running the endpoint once a credential is over its limit', async () => {
    const listRecent = vi.fn();
    const { app, consumeCredential } = createCredentialApp([...SCOPES], { activities: { listRecent } });
    consumeCredential.mockRejectedValueOnce(
      new TooManyRequestsError({ message: 'Too many attempts', retryAfterSeconds: 42 }),
    );

    const response = await app.request('/activities', { headers: keyHeaders });

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('42');
    expect(listRecent).not.toHaveBeenCalled();
  });

  it('lists activities when the credential holds activities:read and location:read', async () => {
    const listRecent = vi.fn(() => Promise.resolve({ activities: [], nextCursor: null, total: 0 }));
    const { app } = createCredentialApp(['activities:read', 'location:read'], { activities: { listRecent } });

    const response = await app.request('/activities', { headers: keyHeaders });

    expect(response.status).toBe(200);
    expect(listRecent).toHaveBeenCalledWith(expect.anything(), TEST_API_USER.id);
  });

  it('names the missing scopes when the credential lacks one', async () => {
    const listRecent = vi.fn();
    const { app } = createCredentialApp(['activities:read'], { activities: { listRecent } });

    const response = await app.request('/activities', { headers: keyHeaders });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ statusCode: 403, scopes: ['location:read'] });
    expect(response.headers.get('WWW-Authenticate')).toBe(
      'Bearer error="insufficient_scope", scope="activities:read location:read", resource_metadata="https://fitness.example/.well-known/oauth-protected-resource/api/v1"',
    );
    expect(listRecent).not.toHaveBeenCalled();
  });

  it.each([
    ['POST', '/auth/logout'],
    ['POST', '/auth/activity-events-ticket'],
    ['GET', '/users'],
    ['GET', '/jobs'],
    ['POST', '/upload/strava/imports'],
  ])('keeps %s %s for signed-in sessions', async (method, path) => {
    const { app } = createCredentialApp([...SCOPES]);

    const response = await app.request(path, { method, headers: keyHeaders });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ message: 'This endpoint needs a signed-in session' });
  });

  it.each([
    ['DELETE', '/activities/00000000-0000-4000-8000-000000000002', 'activities:delete'],
    ['PATCH', '/users/me', 'profile:write'],
    ['GET', '/strength/workouts', 'workouts:read'],
    ['GET', '/feed', 'feed:read'],
    ['PUT', '/activities/00000000-0000-4000-8000-000000000002/like', 'likes:write'],
    ['POST', '/live-activities', 'live:write'],
  ])('opens %s %s to credentials holding %s', async (method, path, scope) => {
    const { app } = createCredentialApp(SCOPES.filter((value) => value !== scope));

    const response = await app.request(path, { method, headers: keyHeaders });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ scopes: [scope] });
  });

  it('asks for read, edit and delete separately', async () => {
    const { app } = createCredentialApp(['activities:read', 'activities:write', 'location:read']);

    const response = await app.request('/activities/00000000-0000-4000-8000-000000000002', {
      method: 'DELETE',
      headers: keyHeaders,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ scopes: ['activities:delete'] });
  });

  it.each([
    [['activities:write'] as Scope[], null],
    [['activities:write', 'location:read'] as Scope[], { latitude: 59.33, longitude: 18.07 }],
  ])('echoes an edited activity with %j and shows location %j', async (scopes, location) => {
    const updateById = vi.fn(() =>
      Promise.resolve({
        id: '00000000-0000-4000-8000-000000000002',
        sport: ActivityType.Run,
        name: 'Evening run',
        description: null,
        excludeFromRankings: false,
        mapType: null,
        tags: [],
        startedAt: '2026-09-04T18:00:00.000Z',
        timezoneOffsetMinutes: null,
        location: { latitude: 59.33, longitude: 18.07 },
        metrics: null,
        createdAt: '2026-09-04T18:00:00.000Z',
        updatedAt: '2026-09-04T19:00:00.000Z',
      }),
    );
    const { app } = createCredentialApp(scopes, { activities: { updateById } });

    const response = await app.request('/activities/00000000-0000-4000-8000-000000000002', {
      method: 'PUT',
      headers: { ...keyHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Evening run' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: 'Evening run', location });
  });

  it('answers 403 when a key is used from an address outside its allowlist', async () => {
    const { app, authenticate } = createCredentialApp(['profile:read']);
    authenticate.mockRejectedValueOnce(
      new ForbiddenError({ message: 'This API key cannot be used from your IP address' }),
    );

    const response = await app.request('/auth/me', { headers: keyHeaders });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ message: 'This API key cannot be used from your IP address' });
  });

  it('rejects an unknown, expired or wrong-audience token with a bearer challenge', async () => {
    const { app } = createCredentialApp(['profile:read']);

    const response = await app.request('/auth/me', {
      headers: { Authorization: `Bearer kondis_${'c'.repeat(64)}` },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe(
      'Bearer error="invalid_token", resource_metadata="https://fitness.example/.well-known/oauth-protected-resource/api/v1"',
    );
  });

  it('does not accept a key from the session cookie', async () => {
    const { app, authenticate } = createCredentialApp(['profile:read']);

    const response = await app.request('/auth/me', { headers: { Cookie: `kondis_session=${KEY}` } });

    expect(response.status).toBe(401);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('still gives sessions every route', async () => {
    const { app, authenticate } = createCredentialApp([]);

    const response = await app.request('/auth/me', { headers: apiAuthHeaders() });

    expect(response.status).toBe(200);
    expect(authenticate).not.toHaveBeenCalled();
  });
});
