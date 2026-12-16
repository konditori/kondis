import { getEventListeners } from 'node:events';
import type { ReadStream } from 'node:fs';
import { mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_PREFIX, createApiApp, type ApiDependencies } from 'src/api/app';
import { createNodeServer, nodeFileReader, nodeUploadReader } from 'src/api/node';
import type { TakeoutActivityMetadataDto } from 'src/dtos/upload.dto';
import type { UploadedFileData } from 'src/types/uploads';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

const listUploadTemporaryFiles = async (): Promise<string[]> => {
  const names = await readdir(tmpdir());
  return names.filter((name) => name.startsWith('kondis-upload-'));
};

describe(createNodeServer.name, () => {
  const servers: Server[] = [];
  const temporaryDirectories: string[] = [];

  const startApp = async (dependencies: ApiDependencies): Promise<string> => {
    const server = createNodeServer(createApiApp(dependencies));
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  };

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => closeServer(server)));
    await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  it('serves the API under its prefix with trailing slash and HEAD support', async () => {
    const ping = vi.fn(() => ({ status: 'api' }));
    const baseUrl = await startApp(newApiDependencies({ server: { ping } }));

    const pingResponse = await fetch(`${baseUrl}${API_PREFIX}/ping`);
    expect(await pingResponse.json()).toEqual({ status: 'api' });
    expect(ping).toHaveBeenCalledOnce();

    const trailingSlashResponse = await fetch(`${baseUrl}${API_PREFIX}/ping/`);
    expect(await trailingSlashResponse.json()).toEqual({ status: 'api' });

    const headResponse = await fetch(`${baseUrl}${API_PREFIX}/ping`, { method: 'HEAD' });
    expect(headResponse.status).toBe(200);
    expect(await headResponse.text()).toBe('');

    const unprefixedResponse = await fetch(`${baseUrl}/ping`);
    const missingResponse = await fetch(`${baseUrl}${API_PREFIX}/missing`);
    expect(unprefixedResponse.status).toBe(404);
    expect(missingResponse.status).toBe(404);
  });

  it('dispatches parameterized routes directly to the API', async () => {
    const activityId = '00000000-0000-4000-8000-000000000002';
    const getById = vi.fn(() => Promise.resolve(void 0));
    const updateById = vi.fn(() => Promise.resolve(void 0));
    const baseUrl = await startApp(newApiDependencies({ activities: { getById, updateById }, users: newApiUsers() }));

    const response = await fetch(`${baseUrl}${API_PREFIX}/activities/${activityId}`, {
      headers: apiAuthHeaders(),
    });

    expect(response.status).toBe(404);
    expect(getById).toHaveBeenCalledWith(activityId, TEST_API_USER.id);

    const writeResponse = await fetch(`${baseUrl}${API_PREFIX}/activities/${activityId}`, {
      method: 'PUT',
      headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'API write' }),
    });
    expect(writeResponse.status).toBe(404);
    expect(updateById).toHaveBeenCalledWith(activityId, TEST_API_USER.id, {
      name: 'API write',
      startedAt: undefined,
      excludeFromRankings: undefined,
      tags: undefined,
    });
  });

  it('streams Node multipart activity uploads to a temporary file', async () => {
    const upload = {
      uploadId: '00000000-0000-4000-8000-000000000003',
      status: 'queued' as const,
      error: null,
      activityId: null,
      externalId: 'zluggish:home:42',
      source: 'zluggish',
      byteSize: 9,
      createdAt: '2026-12-16T10:00:00.000Z',
      queued: true,
    };
    const submitActivityUpload = vi.fn(
      async (file: { originalname: string; path: string; size: number } | undefined, _userId, fields: unknown) => {
        expect(file).toMatchObject({ originalname: 'ride.fit', size: 9 });
        expect(await readFile(file!.path, 'utf8')).toBe('fit bytes');
        expect(fields).toEqual({ externalId: 'zluggish:home:42', sport: 'virtual_ride', source: 'zluggish' });
        await rm(file!.path, { force: true });
        return { created: true, upload };
      },
    );
    const baseUrl = await startApp(
      newApiDependencies({
        uploads: nodeUploadReader,
        uploadService: { submitActivityUpload },
        users: newApiUsers(),
      }),
    );
    // The generated SDK sends the file before the text fields.
    const form = new FormData();
    form.append('file', new Blob(['fit bytes']), 'ride.fit');
    form.append('externalId', 'zluggish:home:42');
    form.append('sport', 'virtual_ride');
    form.append('name', '');
    form.append('source', 'zluggish');

    const response = await fetch(`${baseUrl}${API_PREFIX}/upload/activity`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body: form,
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(upload);
    expect(submitActivityUpload).toHaveBeenCalledOnce();
  });

  it.each([
    ['an unknown sport', [['sport', 'zwift']]],
    [
      'a repeated field',
      [
        ['name', 'One'],
        ['name', 'Two'],
      ],
    ],
    [
      'too many fields',
      [
        ['externalId', 'a'],
        ['name', 'b'],
        ['description', 'c'],
        ['sport', 'run'],
        ['source', 'd'],
        ['extra', 'e'],
      ],
    ],
  ])('rejects an activity upload with %s', async (_case, fields) => {
    const submitActivityUpload = vi.fn();
    const baseUrl = await startApp(
      newApiDependencies({
        uploads: nodeUploadReader,
        uploadService: { submitActivityUpload },
        users: newApiUsers(),
      }),
    );
    const form = new FormData();
    for (const [name, value] of fields) {
      form.append(name, value);
    }
    form.append('file', new Blob(['fit bytes']), 'ride.fit');
    const before = await listUploadTemporaryFiles();

    const response = await fetch(`${baseUrl}${API_PREFIX}/upload/activity`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body: form,
    });

    expect(response.status).toBe(400);
    expect(submitActivityUpload).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      const after = await listUploadTemporaryFiles();
      expect(after.filter((name) => !before.includes(name))).toEqual([]);
    });
  });

  it('accepts metadata alongside a streamed Strava takeout activity', async () => {
    const importId = '00000000-0000-4000-8000-000000000002';
    const submitTakeoutActivity = vi.fn(
      async (
        receivedImportId: string,
        userId: string,
        metadata: TakeoutActivityMetadataDto,
        file: UploadedFileData | undefined,
      ) => {
        expect(receivedImportId).toBe(importId);
        expect(userId).toBe(TEST_API_USER.id);
        expect(metadata).toMatchObject({ itemKey: 'activity:activities/lunch-walk.fit', name: 'Lunch Walk' });
        const path = file?.path;
        if (!path) {
          throw new Error('Expected a disk-backed upload');
        }
        expect(file).toMatchObject({ originalname: 'lunch-walk.fit', size: 9 });
        expect(await readFile(path, 'utf8')).toBe('fit bytes');
        await rm(path, { force: true });
        return true;
      },
    );
    const baseUrl = await startApp(
      newApiDependencies({
        uploads: nodeUploadReader,
        uploadService: { submitTakeoutActivity },
        users: newApiUsers(),
      }),
    );
    const form = new FormData();
    form.append(
      'metadata',
      JSON.stringify({
        itemKey: 'activity:activities/lunch-walk.fit',
        kind: 'activity',
        originalName: 'lunch-walk.fit',
        name: 'Lunch Walk',
        description: null,
        tags: [],
      }),
    );
    form.append('forwarded-metadata', 'proxy bookkeeping');
    form.append('file', new Blob(['fit bytes']), 'lunch-walk.fit');

    const response = await fetch(`${baseUrl}${API_PREFIX}/upload/strava/imports/${importId}/activities`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body: form,
    });

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true });
    expect(submitTakeoutActivity).toHaveBeenCalledOnce();
  });

  describe('takeout activity temporary files', () => {
    const importId = '00000000-0000-4000-8000-000000000002';
    const validMetadata = JSON.stringify({
      itemKey: 'activity:activities/lunch-walk.fit',
      originalName: 'lunch-walk.fit',
      name: null,
      description: null,
      tags: [],
    });

    const postTakeoutActivity = async (baseUrl: string, metadata: string | undefined) => {
      const form = new FormData();
      if (metadata !== undefined) {
        form.append('metadata', metadata);
      }
      form.append('file', new Blob([Buffer.alloc(64 * 1024)]), 'lunch-walk.fit');
      return fetch(`${baseUrl}${API_PREFIX}/upload/strava/imports/${importId}/activities`, {
        method: 'POST',
        headers: apiAuthHeaders(),
        body: form,
      });
    };

    it.each([
      ['invalid', 'not-json'],
      ['missing', undefined],
    ])('removes the temporary file when the metadata is %s', async (_label, metadata) => {
      const submitTakeoutActivity = vi.fn();
      const baseUrl = await startApp(
        newApiDependencies({
          uploads: nodeUploadReader,
          uploadService: { submitTakeoutActivity },
          users: newApiUsers(),
        }),
      );
      const before = await listUploadTemporaryFiles();

      const response = await postTakeoutActivity(baseUrl, metadata);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: 'Invalid takeout metadata field' });
      expect(submitTakeoutActivity).not.toHaveBeenCalled();
      await vi.waitFor(async () => {
        const after = await listUploadTemporaryFiles();
        expect(after.filter((name) => !before.includes(name))).toEqual([]);
      });
    });

    it('removes the temporary file when the item is not accepted', async () => {
      let uploadedPath: string | undefined;
      const submitTakeoutActivity = vi.fn(
        (
          _importId: string,
          _userId: string,
          _metadata: TakeoutActivityMetadataDto,
          file: UploadedFileData | undefined,
        ) => {
          uploadedPath = file?.path;
          return Promise.resolve(false);
        },
      );
      const baseUrl = await startApp(
        newApiDependencies({
          uploads: nodeUploadReader,
          uploadService: { submitTakeoutActivity },
          users: newApiUsers(),
        }),
      );

      const response = await postTakeoutActivity(baseUrl, validMetadata);

      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ accepted: false });
      expect(uploadedPath).toMatch(/kondis-upload-/);
      await vi.waitFor(() => expect(stat(uploadedPath!)).rejects.toMatchObject({ code: 'ENOENT' }));
    });

    it('keeps a file the service moved into storage during the request', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'kondis-node-upload-storage-'));
      temporaryDirectories.push(directory);
      const storedPath = join(directory, 'stored.fit');
      const submitTakeoutActivity = vi.fn(
        async (
          _importId: string,
          _userId: string,
          _metadata: TakeoutActivityMetadataDto,
          file: UploadedFileData | undefined,
        ) => {
          await rename(file!.path!, storedPath);
          return true;
        },
      );
      const baseUrl = await startApp(
        newApiDependencies({
          uploads: nodeUploadReader,
          uploadService: { submitTakeoutActivity },
          users: newApiUsers(),
        }),
      );

      const response = await postTakeoutActivity(baseUrl, validMetadata);

      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ accepted: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      await expect(stat(storedPath)).resolves.toMatchObject({ size: 64 * 1024 });
    });
  });

  it('rejects extra avatar form fields before buffering the file', async () => {
    const uploadAvatar = vi.fn();
    const baseUrl = await startApp(
      newApiDependencies({
        uploads: nodeUploadReader,
        userService: { uploadAvatar },
        users: newApiUsers(),
      }),
    );
    const form = new FormData();
    form.append('metadata', 'unexpected');
    form.append('file', new Blob(['avatar']), 'avatar.png');

    const response = await fetch(`${baseUrl}${API_PREFIX}/users/me/avatar`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body: form,
    });

    expect(response.status).toBe(400);
    expect(uploadAvatar).not.toHaveBeenCalled();
  });

  it('buffers one activity image and reads its optional caption', async () => {
    const imageId = '00000000-0000-4000-8000-000000000003';
    const upload = vi.fn(
      (
        _activityId: string,
        file: { originalname: string; size: number; buffer: Buffer } | undefined,
        caption: string | undefined,
      ) => {
        expect(file).toMatchObject({ originalname: 'finish.jpg', size: 11 });
        expect(file?.buffer.toString()).toBe('image bytes');
        expect(file).not.toHaveProperty('path');
        expect(caption).toBe('Finish line');
        return Promise.resolve({
          id: imageId,
          caption: caption ?? null,
          sortOrder: 0,
          width: null,
          height: null,
          status: 'pending' as const,
          thumbnail: null,
          preview: null,
          original: null,
        });
      },
    );
    const baseUrl = await startApp(
      newApiDependencies({ activityImages: { upload }, uploads: nodeUploadReader, users: newApiUsers() }),
    );
    const form = new FormData();
    form.append('caption', 'Finish line');
    form.append('file', new Blob(['image bytes']), 'finish.jpg');

    const response = await fetch(`${baseUrl}${API_PREFIX}/activities/activity-id/images`, {
      method: 'POST',
      headers: apiAuthHeaders(),
      body: form,
    });

    expect(response.status).toBe(201);
    expect(upload).toHaveBeenCalledWith(
      'activity-id',
      expect.objectContaining({ originalname: 'finish.jpg', size: 11 }),
      'Finish line',
      TEST_API_USER.id,
    );
  });

  it('streams files from native Node file handles', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kondis-node-file-'));
    temporaryDirectories.push(directory);
    const path = join(directory, 'original.jpg');
    await writeFile(path, 'image bytes');
    const getFile = vi.fn(
      () => Promise.resolve({ absolutePath: path, mime_type: 'image/jpeg', byte_size: 1100 }) as never,
    );
    const baseUrl = await startApp(
      newApiDependencies({
        activityImages: { getFile },
        files: nodeFileReader,
        users: newApiUsers(),
      }),
    );

    const response = await fetch(`${baseUrl}${API_PREFIX}/activity-images/image-id/original`, {
      headers: apiAuthHeaders(),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.get('Content-Length')).toBe('11');
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Last-Modified')).not.toBeNull();
    expect(await response.text()).toBe('image bytes');
    expect(getFile).toHaveBeenCalledWith('image-id', 'original', TEST_API_USER.id);

    const rangeResponse = await fetch(`${baseUrl}${API_PREFIX}/activity-images/image-id/original`, {
      headers: { ...apiAuthHeaders(), Range: 'bytes=6-' },
    });
    expect(rangeResponse.status).toBe(206);
    expect(rangeResponse.headers.get('Content-Range')).toBe('bytes 6-10/11');
    expect(rangeResponse.headers.get('Content-Length')).toBe('5');
    expect(await rangeResponse.text()).toBe('bytes');

    const conditionalResponse = await fetch(`${baseUrl}${API_PREFIX}/activity-images/image-id/original`, {
      headers: { ...apiAuthHeaders(), 'If-Modified-Since': response.headers.get('Last-Modified')! },
    });
    expect(conditionalResponse.status).toBe(304);
    expect(await conditionalResponse.text()).toBe('');

    const headResponse = await fetch(`${baseUrl}${API_PREFIX}/activity-images/image-id/original`, {
      method: 'HEAD',
      headers: apiAuthHeaders(),
    });
    expect(headResponse.status).toBe(200);
    expect(headResponse.headers.get('Content-Length')).toBe('11');
    expect(await headResponse.text()).toBe('');

    await rm(path);
    const missingGet = await fetch(`${baseUrl}${API_PREFIX}/activity-images/image-id/original`, {
      headers: apiAuthHeaders(),
    });
    const missingHead = await fetch(`${baseUrl}${API_PREFIX}/activity-images/image-id/original`, {
      method: 'HEAD',
      headers: apiAuthHeaders(),
    });
    expect(missingGet.status).toBe(404);
    expect(await missingGet.json()).toMatchObject({ message: 'Image variant does not exist' });
    expect(missingHead.status).toBe(404);
    expect(await missingHead.text()).toBe('');
  });

  it('closes native file handles after metadata-only, completed, and aborted streams', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kondis-node-file-close-'));
    temporaryDirectories.push(directory);
    const path = join(directory, 'file.txt');
    await writeFile(path, Buffer.alloc(256 * 1024, 'a'));
    const probe = await open(path, 'r');
    const fileHandlePrototype = Object.getPrototypeOf(probe) as Pick<FileHandle, 'createReadStream'>;
    await probe.close();
    const originalCreateReadStream = fileHandlePrototype.createReadStream;
    let streamCloseCount = 0;
    const nativeStreams: ReadStream[] = [];
    const createReadStream = vi.spyOn(fileHandlePrototype, 'createReadStream').mockImplementation(function (
      this: FileHandle,
      options,
    ) {
      const nativeClose = this.close;
      this.close = () => {
        streamCloseCount += 1;
        return nativeClose();
      };
      const stream = originalCreateReadStream.call(this, options);
      nativeStreams.push(stream);
      return stream;
    });

    try {
      const metadataOnly = await nodeFileReader.open(path);
      const close = vi.spyOn(metadataOnly, 'close');
      await metadataOnly.close();
      expect(close).toHaveBeenCalledOnce();

      const streamed = await nodeFileReader.open(path);
      const completed = new AbortController();
      const body = await new Response(streamed.stream(undefined, completed.signal)).arrayBuffer();
      expect(body.byteLength).toBe(256 * 1024);
      expect(streamCloseCount).toBe(1);
      expect(getEventListeners(completed.signal, 'abort')).toHaveLength(0);

      const aborting = new AbortController();
      const aborted = await nodeFileReader.open(path);
      const reader = (aborted.stream(undefined, aborting.signal) as ReadableStream<Uint8Array>).getReader();
      const reading = reader.read();
      aborting.abort();

      await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(nativeStreams[1]?.destroyed).toBe(true));
      await vi.waitFor(() => expect(streamCloseCount).toBe(2));
      expect(getEventListeners(aborting.signal, 'abort')).toHaveLength(0);
    } finally {
      createReadStream.mockRestore();
    }
  });
});
