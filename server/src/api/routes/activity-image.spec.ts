import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createOpenApiDocument } from 'src/api/app';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const ACTIVITY_ID = '00000000-0000-4000-8000-000000000002';
const IMAGE_ID = '00000000-0000-4000-8000-000000000003';
const image = {
  id: IMAGE_ID,
  kind: 'image' as const,
  caption: 'Finish line',
  sortOrder: 0,
  width: 1200,
  height: 800,
  durationMs: null,
  status: 'ready' as const,
  progress: null,
  error: null,
  video: null,
  thumbnail: `/api/v1/activity-images/${IMAGE_ID}/thumbnail`,
  medium: `/api/v1/activity-images/${IMAGE_ID}/medium`,
  preview: `/api/v1/activity-images/${IMAGE_ID}/preview`,
  original: `/api/v1/activity-images/${IMAGE_ID}/original`,
};

const newFileReader = (content: string, lastModified: Date) => {
  const bytes = Buffer.from(content);
  const closes: Array<ReturnType<typeof vi.fn>> = [];
  const streams: Array<ReturnType<typeof vi.fn>> = [];
  const open = vi.fn(() => {
    const close = vi.fn(() => Promise.resolve());
    const stream = vi.fn(
      (range?: { start: number; end: number }, _signal?: AbortSignal) =>
        new Uint8Array(range ? bytes.subarray(range.start, range.end + 1) : bytes),
    );
    closes.push(close);
    streams.push(stream);
    return Promise.resolve({ size: bytes.length, lastModified, close, stream });
  });
  return { closes, files: { open }, open, streams };
};

describe('API activity image routes', () => {
  it('delegates authenticated image upload, list, update, and delete requests', async () => {
    const file = { originalname: 'finish.jpg', size: 3, buffer: Buffer.from('img') };
    const read = vi.fn(() => Promise.resolve({ file, caption: 'Finish line' }));
    const upload = vi.fn(() => Promise.resolve(image));
    const list = vi.fn(() => Promise.resolve([image]));
    const update = vi.fn(() => Promise.resolve({ ...image, caption: null, sortOrder: 1 }));
    const deleteImage = vi.fn(() => Promise.resolve(true));
    const app = createApiApp(
      newApiDependencies({
        activityImages: { delete: deleteImage, list, update, upload },
        uploads: { read },
        users: newApiUsers(),
      }),
    );

    // Older clients still send multipart form data.
    const form = new FormData();
    form.append('file', new File(['img'], 'finish.jpg', { type: 'image/jpeg' }));
    form.append('caption', 'Finish line');
    const uploaded = await app.request(`/activities/${ACTIVITY_ID}/images`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body: form,
    });
    expect(uploaded.status).toBe(201);
    expect(read).toHaveBeenCalledWith(expect.any(Request), undefined, 'image');
    expect(upload).toHaveBeenCalledWith(ACTIVITY_ID, file, 'Finish line', TEST_API_USER.id);

    const listed = await app.request(`/activities/${ACTIVITY_ID}/images`, { headers: apiAuthHeaders() });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([image]);
    expect(list).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id);

    const updated = await app.request(`/activities/${ACTIVITY_ID}/images/${IMAGE_ID}`, {
      method: 'PATCH',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ caption: null, sortOrder: 1 }),
    });
    expect(updated.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ACTIVITY_ID, IMAGE_ID, { caption: null, sortOrder: 1 }, TEST_API_USER.id);

    const deleted = await app.request(`/activities/${ACTIVITY_ID}/images/${IMAGE_ID}`, {
      method: 'DELETE',
      headers: apiAuthHeaders(),
    });
    expect(deleted.status).toBe(204);
    expect(deleteImage).toHaveBeenCalledWith(ACTIVITY_ID, IMAGE_ID, TEST_API_USER.id);
  });

  it('reads a raw image body with its caption and file name from the query', async () => {
    const read = vi.fn();
    const upload = vi.fn(() => Promise.resolve(image));
    const app = createApiApp(
      newApiDependencies({ activityImages: { upload }, uploads: { read }, users: newApiUsers() }),
    );

    const response = await app.request(
      `/activities/${ACTIVITY_ID}/images?caption=${encodeURIComponent('Finish line')}&filename=finish.jpg`,
      { method: 'POST', headers: { ...apiAuthHeaders(), 'Content-Type': 'image/jpeg' }, body: Buffer.from('img') },
    );

    expect(response.status).toBe(201);
    expect(read).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledWith(
      ACTIVITY_ID,
      { originalname: 'finish.jpg', size: 3, buffer: Buffer.from('img') },
      'Finish line',
      TEST_API_USER.id,
    );
  });

  it('names a raw image after its media type and rejects one over the size limit', async () => {
    const upload = vi.fn(() => Promise.resolve(image));
    const app = createApiApp(newApiDependencies({ activityImages: { upload }, users: newApiUsers() }));

    const named = await app.request(`/activities/${ACTIVITY_ID}/images`, {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'image/png' },
      body: Buffer.from('png'),
    });
    expect(named.status).toBe(201);
    expect(upload).toHaveBeenCalledWith(
      ACTIVITY_ID,
      expect.objectContaining({ originalname: 'upload.png', size: 3 }),
      undefined,
      TEST_API_USER.id,
    );

    const tooLarge = await app.request(`/activities/${ACTIVITY_ID}/images`, {
      method: 'POST',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'image/jpeg' },
      body: new ReadableStream({
        start(controller) {
          const chunk = new Uint8Array(1024 * 1024);
          for (let index = 0; index < 26; index += 1) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect(tooLarge.status).toBe(413);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('returns 404 when an image cannot be deleted', async () => {
    const deleteImage = vi.fn(() => Promise.resolve(false));
    const response = await createApiApp(
      newApiDependencies({ activityImages: { delete: deleteImage }, users: newApiUsers() }),
    ).request(`/activities/${ACTIVITY_ID}/images/${IMAGE_ID}`, {
      method: 'DELETE',
      headers: apiAuthHeaders(),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: 'Image does not exist' });
  });

  it('streams image files with handle metadata and closes the handle for HEAD', async () => {
    const lastModified = new Date('2026-08-20T12:00:00Z');
    const getFile = vi.fn(
      () =>
        Promise.resolve({
          absolutePath: '/images/finish.jpg',
          mime_type: 'image/jpeg',
          byte_size: 300,
        }) as never,
    );
    const files = newFileReader('img', lastModified);
    const app = createApiApp(
      newApiDependencies({ activityImages: { getFile }, files: files.files, users: newApiUsers() }),
    );
    const path = `/activity-images/${IMAGE_ID}/original`;

    const response = await app.request(path, { headers: apiAuthHeaders() });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('img');
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.get('Content-Length')).toBe('3');
    expect(response.headers.get('Content-Disposition')).toBe('inline');
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Last-Modified')).toBe(lastModified.toUTCString());
    expect(getFile).toHaveBeenCalledWith(IMAGE_ID, 'original', TEST_API_USER.id);
    expect(files.open).toHaveBeenCalledWith('/images/finish.jpg', { metadataOnly: false });
    expect(files.streams[0]).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
    expect(files.closes[0]).not.toHaveBeenCalled();

    const head = await app.request(path, { method: 'HEAD', headers: apiAuthHeaders() });
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe('3');
    expect(files.open).toHaveBeenCalledTimes(2);
    expect(files.open).toHaveBeenLastCalledWith('/images/finish.jpg', { metadataOnly: true });
    expect(files.streams[1]).not.toHaveBeenCalled();
    expect(files.closes[1]).toHaveBeenCalledOnce();
  });

  it('serves the medium size, and no variant it does not know', async () => {
    const getFile = vi.fn(() =>
      Promise.resolve({ absolutePath: '/images/medium.webp', mime_type: 'image/webp' } as never),
    );
    const { files } = newFileReader('img', new Date('2026-08-20T12:00:00Z'));
    const app = createApiApp(newApiDependencies({ activityImages: { getFile }, files, users: newApiUsers() }));
    const request = (variant: string) =>
      app.request(`/activity-images/${IMAGE_ID}/${variant}`, { headers: apiAuthHeaders() });

    const medium = await request('medium');
    expect(medium.status).toBe(200);
    expect(medium.headers.get('Content-Type')).toBe('image/webp');
    expect(getFile).toHaveBeenCalledExactlyOnceWith(IMAGE_ID, 'medium', TEST_API_USER.id);
    await expect(request('large')).resolves.toMatchObject({ status: 404 });
    expect(getFile).toHaveBeenCalledOnce();
  });

  it('serves single byte ranges and rejects unsatisfiable ranges', async () => {
    const getFile = vi.fn(() =>
      Promise.resolve({ absolutePath: '/images/finish.jpg', mime_type: 'image/jpeg', byte_size: 3 } as never),
    );
    const files = newFileReader('img', new Date('2026-08-20T12:00:00Z'));
    const app = createApiApp(
      newApiDependencies({ activityImages: { getFile }, files: files.files, users: newApiUsers() }),
    );
    const path = `/activity-images/${IMAGE_ID}/original`;

    const range = await app.request(path, { headers: { ...apiAuthHeaders(), Range: 'bytes=1-' } });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe('mg');
    expect(files.open).toHaveBeenLastCalledWith('/images/finish.jpg', { metadataOnly: true });
    expect(range.headers.get('Content-Range')).toBe('bytes 1-2/3');
    expect(range.headers.get('Content-Length')).toBe('2');
    expect(range.headers.get('Accept-Ranges')).toBe('bytes');
    expect(files.streams[0]).toHaveBeenCalledWith({ start: 1, end: 2 }, expect.any(AbortSignal));

    const suffix = await app.request(path, { headers: { ...apiAuthHeaders(), Range: 'bytes=-1' } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe('g');
    expect(suffix.headers.get('Content-Range')).toBe('bytes 2-2/3');
    expect(files.streams[1]).toHaveBeenCalledWith({ start: 2, end: 2 }, expect.any(AbortSignal));

    const unsatisfiable = await app.request(path, { headers: { ...apiAuthHeaders(), Range: 'bytes=3-' } });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('Content-Range')).toBe('bytes */3');
    expect(await unsatisfiable.text()).toBe('');
    expect(files.streams[2]).not.toHaveBeenCalled();
    expect(files.closes[2]).toHaveBeenCalledOnce();
  });

  it('honors current If-Range dates and ignores stale or non-date validators', async () => {
    const lastModified = new Date('2026-08-20T12:00:00Z');
    const getFile = vi.fn(() =>
      Promise.resolve({ absolutePath: '/images/finish.jpg', mime_type: 'image/jpeg', byte_size: 30 } as never),
    );
    const files = newFileReader('img', lastModified);
    const app = createApiApp(
      newApiDependencies({ activityImages: { getFile }, files: files.files, users: newApiUsers() }),
    );
    const path = `/activity-images/${IMAGE_ID}/original`;

    const current = await app.request(path, {
      headers: { ...apiAuthHeaders(), Range: 'bytes=1-', 'If-Range': lastModified.toUTCString() },
    });
    expect(current.status).toBe(206);
    expect(await current.text()).toBe('mg');
    expect(files.streams[0]).toHaveBeenCalledWith({ start: 1, end: 2 }, expect.any(AbortSignal));

    for (const [index, validator] of ['Wed, 19 Aug 2026 12:00:00 GMT', 'not-a-date', '"image-etag"'].entries()) {
      const response = await app.request(path, {
        headers: { ...apiAuthHeaders(), Range: 'bytes=1-', 'If-Range': validator },
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('img');
      expect(response.headers.get('Content-Range')).toBeNull();
      expect(files.streams[index + 1]).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
    }
  });

  it('does not open an already-aborted request and closes a file opened while aborting', async () => {
    const getFile = vi.fn(() =>
      Promise.resolve({ absolutePath: '/images/finish.jpg', mime_type: 'image/jpeg', byte_size: 3 } as never),
    );
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const open = vi.fn();
    const app = createApiApp(
      newApiDependencies({ activityImages: { getFile }, files: { open }, users: newApiUsers() }),
    );
    const path = `/activity-images/${IMAGE_ID}/original`;

    const error = vi.spyOn(console, 'error').mockImplementation(() => null);
    const alreadyAbortedResponse = await app.request(path, {
      headers: apiAuthHeaders(),
      signal: alreadyAborted.signal,
    });
    expect(alreadyAbortedResponse.status).toBe(500);
    expect(open).not.toHaveBeenCalled();

    const close = vi.fn(() => Promise.resolve());
    const stream = vi.fn();
    const { promise: opened, resolve: resolveOpen } = Promise.withResolvers<{
      size: number;
      lastModified: Date;
      close: typeof close;
      stream: typeof stream;
    }>();
    open.mockImplementationOnce(() => opened);
    const aborting = new AbortController();
    const response = app.request(path, { headers: apiAuthHeaders(), signal: aborting.signal });
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    aborting.abort();
    resolveOpen({ size: 3, lastModified: new Date('2026-08-20T12:00:00Z'), close, stream });

    const abortedResponse = await response;
    expect(abortedResponse.status).toBe(500);
    expect(stream).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('returns 304 for conditional GET and HEAD requests and closes each handle', async () => {
    const lastModified = new Date('2026-08-20T12:00:00.500Z');
    const getFile = vi.fn(() =>
      Promise.resolve({ absolutePath: '/images/finish.jpg', mime_type: 'image/jpeg', byte_size: 3 } as never),
    );
    const files = newFileReader('img', lastModified);
    const app = createApiApp(
      newApiDependencies({ activityImages: { getFile }, files: files.files, users: newApiUsers() }),
    );
    const path = `/activity-images/${IMAGE_ID}/original`;
    const headers = { ...apiAuthHeaders(), 'If-Modified-Since': lastModified.toUTCString() };

    const get = await app.request(path, { headers });
    expect(get.status).toBe(304);
    expect(get.headers.get('Last-Modified')).toBe(lastModified.toUTCString());
    expect(files.streams[0]).not.toHaveBeenCalled();
    expect(files.closes[0]).toHaveBeenCalledOnce();

    const head = await app.request(path, { method: 'HEAD', headers });
    expect(head.status).toBe(304);
    expect(await head.text()).toBe('');
    expect(files.open).toHaveBeenCalledTimes(2);
    expect(files.open).toHaveBeenLastCalledWith('/images/finish.jpg', { metadataOnly: true });
    expect(files.streams[1]).not.toHaveBeenCalled();
    expect(files.closes[1]).toHaveBeenCalledOnce();
  });

  it('returns 404 for an invalid variant without delegating to the service', async () => {
    const getFile = vi.fn();
    const response = await createApiApp(
      newApiDependencies({ activityImages: { getFile }, users: newApiUsers() }),
    ).request(`/activity-images/${IMAGE_ID}/large`, { headers: apiAuthHeaders() });

    expect(response.status).toBe(404);
    expect(getFile).not.toHaveBeenCalled();
  });

  it('preserves activity image operation ids and schema references', () => {
    const document = createOpenApiDocument(createApiApp(newApiDependencies()));

    expect(document.paths['/activities/{id}/images']?.post).toMatchObject({
      operationId: 'ActivityImageController_upload',
      responses: {
        201: {
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ActivityImageDto_Output' } } },
        },
      },
      summary: 'Upload an image to an activity',
      tags: ['activity-images'],
    });
    expect(document.paths['/activities/{id}/images']?.get).toMatchObject({
      operationId: 'ActivityImageController_list',
      responses: {
        200: {
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ActivityImageListDto_Output' } } },
        },
      },
    });
    expect(document.paths['/activities/{activityId}/images/{imageId}']?.patch).toMatchObject({
      operationId: 'ActivityImageController_update',
      requestBody: {
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ActivityImageUpdateDto' } } },
      },
    });
    expect(document.paths['/activities/{activityId}/images/{imageId}']?.delete).toMatchObject({
      operationId: 'ActivityImageController_delete',
      responses: { 204: { description: '' } },
    });
    expect(document.paths['/activity-images/{imageId}/{variant}']?.get).toMatchObject({
      operationId: 'ActivityImageController_file',
      responses: {
        200: {
          description: 'Image variant',
          content: { 'image/*': { schema: { type: 'string', format: 'binary' } } },
        },
        206: {
          description: 'Requested image byte range',
          content: { 'image/*': { schema: { type: 'string', format: 'binary' } } },
        },
        304: { description: 'Image variant was not modified' },
        404: { description: 'Image variant does not exist' },
        416: { description: 'Requested byte range is not satisfiable' },
      },
      summary: 'Read an image or video variant',
    });
  });
});
