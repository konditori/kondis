import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createOpenApiDocument } from 'src/api/app';
import type { ActivityDto } from 'src/dtos/activity.dto';
import { ActivityType, StreamType } from 'src/enum';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const ACTIVITY_ID = '00000000-0000-4000-8000-000000000002';

describe('API activity routes', () => {
  it('serves public activity types without an account lookup', async () => {
    const findSession = vi.fn(() => Promise.resolve(undefined));
    const response = await createApiApp(newApiDependencies({ sessions: { findSession } })).request('/activities/types');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'run' })]));
    expect(findSession).not.toHaveBeenCalled();
  });

  it('requires authentication for activity tags', async () => {
    const response = await createApiApp(newApiDependencies()).request('/activities/tags');

    expect(response.status).toBe(401);
  });

  it('creates an activity from direct data', async () => {
    const createDirectActivity = vi.fn((): Promise<ActivityDto> =>
      Promise.resolve({
        id: ACTIVITY_ID,
        uploadId: '00000000-0000-4000-8000-000000000003',
        userId: TEST_API_USER.id,
        sport: 'run',
        name: 'Morning run',
        description: null,
        excludeFromRankings: false,
        mapType: null,
        tags: [],
        startedAt: '2026-09-08T07:00:00.000Z',
        timezoneOffsetMinutes: 0,
        location: null,
        metrics: {
          elapsedTime: 60,
          movingTime: 60,
          distance: 200,
          elevationGain: 2,
          elevationLoss: 1,
          avgSpeed: 3.3,
          maxSpeed: 4,
          avgHr: 140,
          maxHr: 150,
          avgCadence: null,
          maxCadence: null,
          avgPower: null,
          maxPower: null,
          normalizedPower: null,
          calories: 20,
        },
        createdAt: '2026-09-08T07:01:00.000Z',
        updatedAt: '2026-09-08T07:01:00.000Z',
      } as ActivityDto),
    );
    const app = createApiApp(newApiDependencies({ activities: { createDirectActivity }, users: newApiUsers() }));
    const payload = {
      sport: 'run',
      name: 'Morning run',
      description: null,
      tags: [],
      startedAt: '2026-09-08T07:00:00.000Z',
      timezoneOffsetMinutes: 0,
      metrics: {
        elapsedTime: 60,
        movingTime: 60,
        distance: 200,
        elevationGain: 2,
        elevationLoss: 1,
        avgSpeed: 3.3,
        maxSpeed: 4,
        avgHr: 140,
        maxHr: 150,
        avgCadence: null,
        maxCadence: null,
        avgPower: null,
        maxPower: null,
        normalizedPower: null,
        calories: 20,
      },
      streams: [{ type: StreamType.Time, data: [0, 60] }],
      laps: [],
    };
    const response = await app.request('/activities', {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    expect(response.status).toBe(201);
    expect(createDirectActivity).toHaveBeenCalledWith(TEST_API_USER.id, payload);
  });

  it('rejects incomplete direct activity data', async () => {
    const createDirectActivity = vi.fn();
    const app = createApiApp(newApiDependencies({ activities: { createDirectActivity }, users: newApiUsers() }));
    const response = await app.request('/activities', {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ sport: 'run' }),
    });

    expect(response.status).toBe(400);
    expect(createDirectActivity).not.toHaveBeenCalled();
  });

  it('validates inputs and delegates authenticated reads to the activity service', async () => {
    const listRecent = vi.fn(() => Promise.resolve({ activities: [], nextCursor: null, total: 0 }));
    const listBestEfforts = vi.fn(() =>
      Promise.resolve({
        sport: 'run' as const,
        type: '5k' as const,
        valueKind: 'duration' as const,
        higherIsBetter: false,
        distance: 5000 as const,
        duration: null,
        options: [],
        efforts: [],
      }),
    );
    const listBestEffortRecords = vi.fn(() =>
      Promise.resolve({
        efforts: [
          {
            sport: 'run' as const,
            type: '5k' as const,
            valueKind: 'duration' as const,
            value: 1300,
            activityId: ACTIVITY_ID,
            startedAt: '2026-09-04T18:00:00.000Z',
          },
        ],
      }),
    );
    const getById = vi.fn(() => Promise.resolve(void 0));
    const listMatchedRoutes = vi.fn(() => Promise.resolve({ sourceActivityId: ACTIVITY_ID, activities: null }));
    const app = createApiApp(
      newApiDependencies({
        activities: { getById, listBestEffortRecords, listBestEfforts, listMatchedRoutes, listRecent },
        users: newApiUsers(),
      }),
    );
    const request = (path: string) => app.request(path, { headers: apiAuthHeaders() });

    const recentResponse = await request('/activities?limit=12&tagMatch=all');
    expect(recentResponse.status).toBe(200);
    expect(listRecent).toHaveBeenCalledWith({ limit: 12, tagMatch: 'all' }, TEST_API_USER.id);

    const bestEffortsResponse = await request('/activities/best-efforts/run/5k');
    expect(bestEffortsResponse.status).toBe(200);
    expect(listBestEfforts).toHaveBeenCalledWith('run', '5k', TEST_API_USER.id);

    const recordsResponse = await request('/activities/best-efforts');
    expect(recordsResponse.status).toBe(200);
    expect(await recordsResponse.json()).toMatchObject({ efforts: [{ type: '5k', activityId: ACTIVITY_ID }] });
    expect(listBestEffortRecords).toHaveBeenCalledWith(TEST_API_USER.id);

    const activityResponse = await request(`/activities/${ACTIVITY_ID}`);
    expect(activityResponse.status).toBe(404);
    expect(await activityResponse.json()).toMatchObject({ message: `Activity ${ACTIVITY_ID} does not exist` });
    expect(getById).toHaveBeenLastCalledWith(ACTIVITY_ID, TEST_API_USER.id, {});

    await request(`/activities/${ACTIVITY_ID}?track=simplified&analysis=splits&later=1`);
    expect(getById).toHaveBeenLastCalledWith(ACTIVITY_ID, TEST_API_USER.id, {
      track: 'simplified',
      analysis: 'splits',
    });

    // Values this server does not know give the whole activity, not an error.
    await request(`/activities/${ACTIVITY_ID}?track=smoothed&analysis=laps`);
    expect(getById).toHaveBeenLastCalledWith(ACTIVITY_ID, TEST_API_USER.id, {});
    await request(`/activities/${ACTIVITY_ID}?track=simplified&analysis=splits&analysis=none`);
    expect(getById).toHaveBeenLastCalledWith(ACTIVITY_ID, TEST_API_USER.id, { track: 'simplified' });

    const matchesResponse = await request(`/activities/${ACTIVITY_ID}/matched-routes`);
    expect(matchesResponse.status).toBe(200);
    expect(listMatchedRoutes).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id);
  });

  it('rejects invalid activity ids before calling the service', async () => {
    const getById = vi.fn();
    const app = createApiApp(newApiDependencies({ activities: { getById }, users: newApiUsers() }));
    const response = await app.request('/activities/not-a-uuid', { headers: apiAuthHeaders() });

    expect(response.status).toBe(400);
    expect(getById).not.toHaveBeenCalled();
  });

  it('validates and delegates activity updates and deletes', async () => {
    const updatedActivity: ActivityDto = {
      id: ACTIVITY_ID,
      sport: ActivityType.Run,
      name: 'Evening run',
      description: null,
      excludeFromRankings: false,
      mapType: null,
      tags: ['race' as const],
      startedAt: '2026-09-04T18:00:00.000Z',
      timezoneOffsetMinutes: null,
      location: null,
      metrics: null,
      createdAt: '2026-09-04T18:00:00.000Z',
      updatedAt: '2026-09-04T19:00:00.000Z',
    };
    const updateById = vi.fn(() => Promise.resolve(updatedActivity));
    const deleteById = vi.fn(() => Promise.resolve(true));
    const app = createApiApp(newApiDependencies({ activities: { deleteById, updateById }, users: newApiUsers() }));
    const headers = { ...apiAuthHeaders(), 'Content-Type': 'application/json' };

    const update = await app.request(`/activities/${ACTIVITY_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ name: 'Evening run', tags: ['race'], startedAt: updatedActivity.startedAt }),
    });
    expect(update.status).toBe(200);
    expect(await update.json()).toEqual(updatedActivity);
    expect(updateById).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id, {
      name: 'Evening run',
      tags: ['race'],
      startedAt: new Date(updatedActivity.startedAt),
      excludeFromRankings: undefined,
    });

    const deletion = await app.request(`/activities/${ACTIVITY_ID}`, {
      method: 'DELETE',
      headers: apiAuthHeaders(),
    });
    expect(deletion.status).toBe(204);
    expect(deleteById).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id);
  });

  it('returns 404 for activity mutations that do not find the activity', async () => {
    const updateById = vi.fn(() => Promise.resolve(void 0));
    const deleteById = vi.fn(() => Promise.resolve(false));
    const app = createApiApp(newApiDependencies({ activities: { deleteById, updateById }, users: newApiUsers() }));

    const update = await app.request(`/activities/${ACTIVITY_ID}`, {
      method: 'PUT',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Missing activity' }),
    });
    const deletion = await app.request(`/activities/${ACTIVITY_ID}`, {
      method: 'DELETE',
      headers: apiAuthHeaders(),
    });

    expect(update.status).toBe(404);
    expect(deletion.status).toBe(404);
  });

  it('rejects invalid activity mutation inputs before calling the service', async () => {
    const updateById = vi.fn();
    const deleteById = vi.fn();
    const app = createApiApp(newApiDependencies({ activities: { deleteById, updateById }, users: newApiUsers() }));

    const update = await app.request(`/activities/${ACTIVITY_ID}`, {
      method: 'PUT',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const deletion = await app.request('/activities/not-a-uuid', {
      method: 'DELETE',
      headers: apiAuthHeaders(),
    });

    expect(update.status).toBe(400);
    expect(deletion.status).toBe(400);
    expect(updateById).not.toHaveBeenCalled();
    expect(deleteById).not.toHaveBeenCalled();
  });

  it('preserves activity mutation operation ids and schema references', () => {
    const document = createOpenApiDocument(createApiApp(newApiDependencies()));

    expect(document.paths['/activities/{id}']?.put).toMatchObject({
      operationId: 'ActivityController_updateById',
      requestBody: {
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ActivityUpdateDto' } } },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ActivityDto_Output' } } },
        },
      },
      summary: 'Update one activity',
      tags: ['activities'],
    });
    expect(document.paths['/activities/{id}']?.delete).toMatchObject({
      operationId: 'ActivityController_deleteById',
      responses: { 204: { description: '' } },
      summary: 'Delete one activity',
      tags: ['activities'],
    });
  });
});
