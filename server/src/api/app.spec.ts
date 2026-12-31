import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createOpenApiDocument, type ApiDependencies } from 'src/api/app';
import type { ApiCredentialLookup } from 'src/api/auth';
import { ROUTE_SCOPES } from 'src/api/scopes';
import type { ActivityImageDto } from 'src/dtos/activity-image.dto';
import { ActivityType } from 'src/enum';
import { NotFoundError, TooManyRequestsError } from 'src/errors';
import { SCOPES, type Scope } from 'src/mcp/context';
import type { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const findNoSession = (_token: string) => Promise.resolve(undefined);
const listNoUsers = () => Promise.resolve([]);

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

  it('keeps original photos, which can hold GPS coordinates, from credentials without location:read', async () => {
    const id = '00000000-0000-4000-8000-000000000003';
    const url = (variant: string) => `/api/v1/activity-images/${id}/${variant}`;
    const image: ActivityImageDto = {
      id,
      kind: 'image',
      caption: null,
      sortOrder: 0,
      width: 1200,
      height: 800,
      durationMs: null,
      status: 'ready',
      progress: null,
      error: null,
      thumbnail: url('thumbnail'),
      preview: url('preview'),
      original: url('original'),
      video: null,
    };
    const video = { video: { ...image, kind: 'video' as const }, upload: { size: 1, received: 1, chunkSize: 1 } };
    const getFile = vi.fn((_id: string, variant: string) =>
      Promise.reject(new NotFoundError({ message: `Looked for ${variant}` })),
    );
    const overrides = {
      activityImages: {
        getFile,
        list: () => Promise.resolve([image]),
        update: () => Promise.resolve(image),
        upload: () => Promise.resolve(image),
      },
      activityVideos: {
        createUpload: () => Promise.resolve(video),
        getUpload: () => Promise.resolve(video),
        listUnfinished: () => Promise.resolve([{ ...video, filename: 'a.mp4' }]),
        receiveChunk: () => Promise.resolve(video),
      },
    };
    const activity = '/activities/00000000-0000-4000-8000-000000000002';
    const json = { 'Content-Type': 'application/json' };
    const requests: [string, RequestInit][] = [
      [`${activity}/images`, {}],
      [`${activity}/images`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: 'img' }],
      [`${activity}/images/${id}`, { method: 'PATCH', headers: json, body: '{"sortOrder":1}' }],
      [`${activity}/videos`, { method: 'POST', headers: json, body: '{"filename":"a.mp4","size":1}' }],
      [`${activity}/videos`, {}],
      [`${activity}/videos/${id}`, {}],
      [
        `${activity}/videos/${id}/upload?offset=0`,
        { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: 'v' },
      ],
    ];
    const photos = createCredentialApp(['photos:read', 'photos:write'], overrides).app;
    const located = createCredentialApp(['photos:read', 'photos:write', 'location:read'], overrides).app;

    for (const [path, init] of requests) {
      const headers = { ...init.headers, ...keyHeaders };
      const hidden = await photos.request(path, { ...init, headers });
      expect(hidden.ok).toBe(true);
      const body = await hidden.text();
      expect(body).toContain(url('preview'));
      expect(body).not.toContain(url('original'));
      const shown = await located.request(path, { ...init, headers });
      expect(await shown.text()).toContain(url('original'));
    }

    for (const path of [url('original'), url('%6Friginal')]) {
      const refused = await photos.request(path.replace('/api/v1', ''), { headers: keyHeaders });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ scopes: ['location:read'] });
      expect(refused.headers.get('WWW-Authenticate')).toContain('error="insufficient_scope"');
    }
    expect(getFile).not.toHaveBeenCalled();

    await photos.request(`/activity-images/${id}/preview`, { headers: keyHeaders });
    await located.request(`/activity-images/${id}/original`, { headers: keyHeaders });
    expect(getFile.mock.calls.map(([, variant]) => variant)).toEqual(['preview', 'original']);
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
