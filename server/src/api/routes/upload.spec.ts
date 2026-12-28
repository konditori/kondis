import { describe, expect, it, vi } from 'vitest';

import { createApiApp } from 'src/api/app';
import { TakeoutSource } from 'src/enum';
import { NotFoundError } from 'src/errors';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const importId = '00000000-0000-4000-8000-000000000002';
const status = {
  importId,
  status: 'receiving' as const,
  archive: { name: 'export_1.zip', size: 40, received: 16, chunkSize: 16 },
  total: null,
  uploaded: 0,
  processed: 0,
  failed: 0,
  duplicates: 0,
  error: null,
  failures: [],
  createdAt: '2026-12-17T10:00:00.000Z',
  updatedAt: '2026-12-17T10:01:00.000Z',
};

const sendActivity = async (headers: Record<string, string>) => {
  const read = vi.fn(() => Promise.resolve({ file: undefined, fields: {} }));
  const submitActivityUpload = vi.fn(() => Promise.reject(new NotFoundError({ message: 'Not taken in this test' })));
  const app = createApiApp(newApiDependencies({ uploads: { read }, uploadService: { submitActivityUpload } }));
  const response = await app.request('/upload/activity', {
    method: 'POST',
    headers: { ...apiAuthHeaders(), ...headers },
    body: new FormData(),
  });
  return { response, read, submitActivityUpload };
};

describe('POST /upload/activity', () => {
  it('refuses a file that someone else chose, before reading it', async () => {
    const { response, read, submitActivityUpload } = await sendActivity({ 'X-Kondis-User': importId });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ message: 'Another account is signed in now' });
    expect(read).not.toHaveBeenCalled();
    expect(submitActivityUpload).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([{}, { 'X-Kondis-User': TEST_API_USER.id }])(
    'takes a file sent with %o',
    async (headers) => {
      const { submitActivityUpload } = await sendActivity(headers);
      expect(submitActivityUpload).toHaveBeenCalledWith(undefined, TEST_API_USER.id, {});
    },
  );
});

describe('API takeout import routes', () => {
  it('starts an import for a named .zip of a given size', async () => {
    const createTakeoutImport = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(newApiDependencies({ uploadService: { createTakeoutImport }, users: newApiUsers() }));

    const response = await app.request('/upload/strava/imports', {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'export_1.zip', size: 40 }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(status);
    expect(createTakeoutImport).toHaveBeenCalledWith(TEST_API_USER.id, TakeoutSource.Strava, {
      name: 'export_1.zip',
      size: 40,
    });
  });

  it('sends each source to its own import', async () => {
    const createTakeoutImport = vi.fn(() => Promise.resolve(status));
    const listTakeoutImports = vi.fn(() => Promise.resolve({ imports: [] }));
    const cancelTakeoutImport = vi.fn(() => Promise.resolve(true));
    const app = createApiApp(
      newApiDependencies({
        uploadService: { createTakeoutImport, listTakeoutImports, cancelTakeoutImport },
        users: newApiUsers(),
      }),
    );

    const created = await app.request('/upload/kondis/imports', {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'kondis-takeout-001.zip', size: 40 }),
    });
    const listed = await app.request('/upload/kondis/imports', { headers: apiAuthHeaders() });
    const cancelled = await app.request(`/upload/kondis/imports/${importId}/cancel`, {
      method: 'POST',
      headers: apiAuthHeaders(),
    });

    expect([created.status, listed.status, cancelled.status]).toEqual([201, 200, 204]);
    expect(createTakeoutImport).toHaveBeenCalledWith(TEST_API_USER.id, TakeoutSource.Kondis, {
      name: 'kondis-takeout-001.zip',
      size: 40,
    });
    expect(listTakeoutImports).toHaveBeenCalledWith(TEST_API_USER.id, TakeoutSource.Kondis);
    expect(cancelTakeoutImport).toHaveBeenCalledWith(importId, TEST_API_USER.id, TakeoutSource.Kondis);
  });

  it('refuses a file that is not a .zip', async () => {
    const createTakeoutImport = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(newApiDependencies({ uploadService: { createTakeoutImport }, users: newApiUsers() }));

    const response = await app.request('/upload/strava/imports', {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'activities.csv', size: 40 }),
    });

    expect(response.status).toBe(400);
    expect(createTakeoutImport).not.toHaveBeenCalled();
  });

  it('refuses to start an import with an oversized body', async () => {
    const createTakeoutImport = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(newApiDependencies({ uploadService: { createTakeoutImport }, users: newApiUsers() }));

    const response = await app.request('/upload/strava/imports', {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'export_1.zip', size: 40, padding: 'x'.repeat(200 * 1024) }),
    });

    expect(response.status).toBe(413);
    expect(createTakeoutImport).not.toHaveBeenCalled();
  });

  it('refuses a chunk that announces more than the chunk size before reading it', async () => {
    const receiveTakeoutChunk = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(newApiDependencies({ uploadService: { receiveTakeoutChunk }, users: newApiUsers() }));

    const response = await app.request(`/upload/strava/imports/${importId}/archive?offset=0`, {
      method: 'PUT',
      headers: {
        ...apiAuthHeaders(),
        'content-type': 'application/octet-stream',
        'content-length': String(64 * 1024 * 1024),
      },
      body: new Uint8Array([1]),
    });

    expect(response.status).toBe(413);
    expect(receiveTakeoutChunk).not.toHaveBeenCalled();
  });

  it('stops reading a chunk without a length as soon as it passes the chunk size', async () => {
    const receiveTakeoutChunk = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(newApiDependencies({ uploadService: { receiveTakeoutChunk }, users: newApiUsers() }));
    const piece = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(piece);
        if (sent >= 64) {
          controller.close();
        }
      },
    });

    const response = await app.request(`/upload/strava/imports/${importId}/archive?offset=0`, {
      method: 'PUT',
      headers: { ...apiAuthHeaders(), 'content-type': 'application/octet-stream' },
      body,
      duplex: 'half',
    } as RequestInit);

    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(64);
    expect(receiveTakeoutChunk).not.toHaveBeenCalled();
  });

  it('lists recent imports and reports one import', async () => {
    const listTakeoutImports = vi.fn(() => Promise.resolve({ imports: [status] }));
    const getTakeoutImportStatus = vi.fn(() => Promise.resolve(status));
    const app = createApiApp(
      newApiDependencies({ uploadService: { listTakeoutImports, getTakeoutImportStatus }, users: newApiUsers() }),
    );

    const list = await app.request('/upload/strava/imports', { headers: apiAuthHeaders() });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ imports: [status] });

    const one = await app.request(`/upload/strava/imports/${importId}`, { headers: apiAuthHeaders() });
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual(status);
    expect(listTakeoutImports).toHaveBeenCalledWith(TEST_API_USER.id, TakeoutSource.Strava);
    expect(getTakeoutImportStatus).toHaveBeenCalledWith(importId, TEST_API_USER.id, TakeoutSource.Strava);
  });

  it('cancels an import, and 404s one that is not yours', async () => {
    const cancelTakeoutImport = vi.fn((id: string) => Promise.resolve(id === importId));
    const app = createApiApp(newApiDependencies({ uploadService: { cancelTakeoutImport }, users: newApiUsers() }));

    const cancelled = await app.request(`/upload/strava/imports/${importId}/cancel`, {
      method: 'POST',
      headers: apiAuthHeaders(),
    });
    const missing = await app.request('/upload/strava/imports/00000000-0000-4000-8000-000000000009/cancel', {
      method: 'POST',
      headers: apiAuthHeaders(),
    });

    expect(cancelled.status).toBe(204);
    expect(missing.status).toBe(404);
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
