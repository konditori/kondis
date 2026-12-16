import { describe, expect, it, vi } from 'vitest';

import { createApiApp } from 'src/api/app';
import { NotFoundError } from 'src/errors';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const importId = '00000000-0000-4000-8000-000000000002';
const status = {
  importId,
  status: 'uploading' as const,
  total: 1,
  uploaded: 0,
  processed: 0,
  failed: 0,
  duplicates: 0,
  error: null,
  failures: [],
};

describe('API browser takeout import routes', () => {
  it('checkpoints a manifest and accepts one extracted activity', async () => {
    const activityFile = { originalname: 'run.gpx', size: 9, path: '/tmp/activity' };
    const read = vi.fn(() =>
      Promise.resolve({
        file: activityFile,
        metadata: JSON.stringify({
          itemKey: 'activity:activities/run.gpx',
          originalName: 'run.gpx',
          name: 'Morning run 💨',
          description: '走る',
          tags: [],
        }),
      }),
    );
    const createTakeoutImport = vi.fn(() => Promise.resolve({ importId, status: 'scanning' as const }));
    const scanTakeoutImport = vi.fn(() => Promise.resolve(['activity:activities/run.gpx']));
    const submitTakeoutActivity = vi.fn(() => Promise.resolve(true));
    const app = createApiApp(
      newApiDependencies({
        uploads: { read },
        uploadService: { createTakeoutImport, scanTakeoutImport, submitTakeoutActivity },
        users: newApiUsers(),
      }),
    );

    const created = await app.request('/upload/strava/imports', { method: 'POST', headers: apiAuthHeaders() });
    expect(created.status).toBe(201);
    expect(createTakeoutImport).toHaveBeenCalledWith(TEST_API_USER.id);

    const scan = await app.request(`/upload/strava/imports/${importId}/scan`, {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [
          {
            itemKey: 'activity:activities/run.gpx',
            kind: 'activity',
            originalName: 'run.gpx',
            name: 'Morning run',
            description: null,
            tags: [],
          },
        ],
      }),
    });
    expect(scan.status).toBe(200);
    expect(await scan.json()).toEqual({ pendingItemKeys: ['activity:activities/run.gpx'] });

    const body = new FormData();
    body.append(
      'metadata',
      JSON.stringify({
        itemKey: 'activity:activities/run.gpx',
        originalName: 'run.gpx',
        name: 'Morning run 💨',
        description: '走る',
        tags: [],
      }),
    );
    body.append('file', new File(['activity'], 'run.gpx'));
    const uploaded = await app.request(`/upload/strava/imports/${importId}/activities`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body,
    });
    expect(uploaded.status).toBe(202);
    expect(read).toHaveBeenLastCalledWith(expect.any(Request), undefined, 'takeoutActivity');
    expect(submitTakeoutActivity).toHaveBeenCalledWith(
      importId,
      TEST_API_USER.id,
      expect.objectContaining({
        itemKey: 'activity:activities/run.gpx',
        originalName: 'run.gpx',
        name: 'Morning run 💨',
        description: '走る',
      }),
      activityFile,
    );
  });

  it('stages one photo for its activity through the multipart photos route', async () => {
    const photoFile = { originalname: '1.jpg', size: 5, path: '/tmp/photo' };
    const read = vi.fn(() =>
      Promise.resolve({
        file: photoFile,
        metadata: JSON.stringify({
          itemKey: 'activity:activities/run.gpx',
          photoKey: 'photo:media/1.jpg',
          caption: 'Finish line',
          sortOrder: 0,
        }),
      }),
    );
    const submitTakeoutPhoto = vi.fn(() => Promise.resolve(true));
    const app = createApiApp(
      newApiDependencies({
        uploads: { read },
        uploadService: { submitTakeoutPhoto },
        users: newApiUsers(),
      }),
    );

    const body = new FormData();
    body.append(
      'metadata',
      JSON.stringify({
        itemKey: 'activity:activities/run.gpx',
        photoKey: 'photo:media/1.jpg',
        caption: 'Finish line',
        sortOrder: 0,
      }),
    );
    body.append('file', new File(['photo'], '1.jpg'));
    const staged = await app.request(`/upload/strava/imports/${importId}/photos`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body,
    });

    expect(staged.status).toBe(202);
    expect(await staged.json()).toEqual({ accepted: true });
    expect(read).toHaveBeenLastCalledWith(expect.any(Request), undefined, 'takeoutPhoto');
    expect(submitTakeoutPhoto).toHaveBeenCalledWith(
      importId,
      TEST_API_USER.id,
      {
        itemKey: 'activity:activities/run.gpx',
        photoKey: 'photo:media/1.jpg',
        caption: 'Finish line',
        sortOrder: 0,
      },
      photoFile,
    );
  });

  it('rejects a photo with invalid metadata', async () => {
    const read = vi.fn(() =>
      Promise.resolve({ file: { originalname: '1.jpg', size: 5, path: '/tmp/photo' }, metadata: '{invalid' }),
    );
    const submitTakeoutPhoto = vi.fn();
    const app = createApiApp(
      newApiDependencies({
        uploads: { read },
        uploadService: { submitTakeoutPhoto },
        users: newApiUsers(),
      }),
    );

    const body = new FormData();
    body.append('metadata', '{invalid');
    body.append('file', new File(['photo'], '1.jpg'));
    const staged = await app.request(`/upload/strava/imports/${importId}/photos`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body,
    });

    expect(staged.status).toBe(400);
    expect(submitTakeoutPhoto).not.toHaveBeenCalled();
  });

  it('accepts an item failure longer than the server stores', async () => {
    const failTakeoutItem = vi.fn(() => Promise.resolve(true));
    const app = createApiApp(newApiDependencies({ uploadService: { failTakeoutItem }, users: newApiUsers() }));
    const error = `<html>${'x'.repeat(10_000)}</html>`;

    const response = await app.request(`/upload/strava/imports/${importId}/items/fail`, {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemKey: 'activity:a.fit', error }),
    });

    expect(response.status).toBe(202);
    expect(failTakeoutItem).toHaveBeenCalledWith(importId, TEST_API_USER.id, 'activity:a.fit', error);
  });

  it('reports processing progress through the new status route', async () => {
    const getTakeoutImportStatus = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(newApiDependencies({ uploadService: { getTakeoutImportStatus }, users: newApiUsers() }));

    const response = await app.request(`/upload/strava/imports/${importId}`, { headers: apiAuthHeaders() });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(status);
    expect(getTakeoutImportStatus).toHaveBeenCalledWith(importId, TEST_API_USER.id);
  });
});

const postActivity = (app: ReturnType<typeof createApiApp>) =>
  app.request('/upload/activity', { method: 'POST', headers: apiAuthHeaders() });

describe('API activity upload routes', () => {
  const uploadId = '00000000-0000-4000-8000-000000000003';
  const upload = {
    uploadId,
    status: 'queued' as const,
    error: null,
    activityId: null,
    externalId: 'zluggish:home:42',
    source: 'zluggish',
    byteSize: 9,
    createdAt: '2026-12-16T10:00:00.000Z',
  };
  const file = { originalname: 'ride.fit', size: 9, path: '/tmp/ride' };
  it('answers 201 for a new upload and passes the validated fields on', async () => {
    const read = vi.fn(() =>
      Promise.resolve({
        file,
        fields: { externalId: 'zluggish:home:42', name: ' Watopia ', description: '', sport: 'virtual_ride' },
      }),
    );
    const submitActivityUpload = vi.fn(() => Promise.resolve({ created: true, upload: { ...upload, queued: true } }));
    const app = createApiApp(
      newApiDependencies({ uploads: { read }, uploadService: { submitActivityUpload }, users: newApiUsers() }),
    );

    const response = await postActivity(app);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ...upload, queued: true });
    expect(submitActivityUpload).toHaveBeenCalledWith(file, TEST_API_USER.id, {
      externalId: 'zluggish:home:42',
      name: 'Watopia',
      sport: 'virtual_ride',
    });
  });

  it('answers 200 with the earlier upload when the externalId was seen before', async () => {
    const read = vi.fn(() => Promise.resolve({ file, fields: { externalId: 'zluggish:home:42' } }));
    const earlier = { ...upload, status: 'parsed' as const, activityId: uploadId, queued: false };
    const submitActivityUpload = vi.fn(() => Promise.resolve({ created: false, upload: earlier }));
    const app = createApiApp(
      newApiDependencies({ uploads: { read }, uploadService: { submitActivityUpload }, users: newApiUsers() }),
    );

    const response = await postActivity(app);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(earlier);
  });

  it.each([
    ['a sport that is not an activity type', { sport: 'cycling' }],
    ['an externalId over 255 characters', { externalId: 'x'.repeat(256) }],
    ['a source over 64 characters', { source: 'x'.repeat(65) }],
  ])('answers 400 for %s', async (_case, fields) => {
    const read = vi.fn(() => Promise.resolve({ file, fields }));
    const submitActivityUpload = vi.fn();
    const app = createApiApp(
      newApiDependencies({ uploads: { read }, uploadService: { submitActivityUpload }, users: newApiUsers() }),
    );

    const response = await postActivity(app);

    expect(response.status).toBe(400);
    expect(submitActivityUpload).not.toHaveBeenCalled();
  });

  it('reads one upload for its owner and 404s otherwise', async () => {
    const getActivityUpload = vi.fn((id: string) =>
      id === uploadId ? Promise.resolve(upload) : Promise.reject(new NotFoundError({ message: 'Upload not found' })),
    );
    const app = createApiApp(newApiDependencies({ uploadService: { getActivityUpload }, users: newApiUsers() }));

    const found = await app.request(`/uploads/${uploadId}`, { headers: apiAuthHeaders() });
    const missing = await app.request(`/uploads/${importId}`, { headers: apiAuthHeaders() });

    expect(found.status).toBe(200);
    expect(await found.json()).toEqual(upload);
    expect(getActivityUpload).toHaveBeenCalledWith(uploadId, TEST_API_USER.id);
    expect(missing.status).toBe(404);
  });

  it('finds uploads by externalId', async () => {
    const findActivityUploads = vi.fn(() => Promise.resolve([upload]));
    const app = createApiApp(newApiDependencies({ uploadService: { findActivityUploads }, users: newApiUsers() }));

    const response = await app.request(`/uploads?externalId=${encodeURIComponent('zluggish:home:42')}`, {
      headers: apiAuthHeaders(),
    });
    const withoutQuery = await app.request('/uploads', { headers: apiAuthHeaders() });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ uploads: [upload] });
    expect(findActivityUploads).toHaveBeenCalledWith('zluggish:home:42', TEST_API_USER.id);
    expect(withoutQuery.status).toBe(400);
  });
});
