import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { API_PREFIX } from 'src/api/app';
import { createNodeApiApp } from 'src/api/node';
import type { TakeoutImportStatusDto } from 'src/dtos/upload.dto';
import { QueueName } from 'src/enum';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import type { KondisDatabase } from 'src/types';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { signIn, startTestServer, type TestServer } from 'test/medium/test-server';
import { virtualRideFit } from 'test/medium/utils';
import { makeZip } from 'test/utils/zip';

const buildTakeout = () =>
  makeZip(
    {
      'export_1/activities.csv': [
        'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Filename,Distance',
        '11,"Dec 1, 2026, 6:00:00 PM",Watopia Figure 8,Virtual Ride,60,activities/11.fit.gz,480',
        '12,2026-12-02T07:00:00Z,Gym warm-up,Workout,900,,',
      ].join('\n'),
      'export_1/profile.csv': 'First Name,Last Name\nStrava,Person\n',
      'export_1/activities/11.fit.gz': gzipSync(virtualRideFit(new Date('2026-12-01T18:00:00Z'))),
      'export_1/media/clip.mp4': new Uint8Array(17 * 1024 * 1024).map((_, index) => index % 251),
    },
    // Stored uncompressed, so the archive needs two chunks and the video straddles them.
    { level: 0 },
  );

let takeout: Promise<Uint8Array> | undefined;
const makeTakeout = () => (takeout ??= buildTakeout());

describe('Takeout archive API', () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let server: TestServer;
  let baseUrl: string;
  let jobs: PgBossJobRepository;
  let headers: Record<string, string>;

  const api = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${baseUrl}${API_PREFIX}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string>) },
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as TakeoutImportStatusDto) : undefined };
  };

  const create = (name: string, size: number, source = 'strava') =>
    api(`/upload/${source}/imports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, size }),
    });

  const sendChunk = (id: string, offset: number, bytes: Uint8Array, source = 'strava') =>
    api(`/upload/${source}/imports/${id}/archive?offset=${offset}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes as Uint8Array<ArrayBuffer>,
    });

  const pollUntilFinished = async (id: string, source = 'strava'): Promise<TakeoutImportStatusDto> => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      await jobs.waitForQueueCompletion(QueueName.BackgroundTask, QueueName.ActivityParsing);
      const { body } = await api(`/upload/${source}/imports/${id}`);
      if (['completed', 'failed', 'cancelled'].includes(body!.status) || Date.now() > deadline) {
        return body!;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    jobs = testApp.app.jobRepository;
    server = await startTestServer(createNodeApiApp(testApp.app));
    baseUrl = server.baseUrl;
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db, jobs);
    headers = await signIn(testApp, baseUrl);
  });

  afterAll(async () => {
    await server?.close();
    await testApp?.destroy();
    await db?.destroy();
  });

  it('receives an archive in chunks, then imports it without the client', async () => {
    const archive = await makeTakeout();
    const created = await create('export_1.zip', archive.length);
    expect(created.status).toBe(201);
    const id = created.body!.importId;
    const { chunkSize } = created.body!.archive!;
    expect(created.body).toMatchObject({ status: 'receiving', archive: { name: 'export_1.zip', received: 0 } });
    expect(archive.length).toBeGreaterThan(chunkSize);

    // A chunk from the future and a short chunk are refused; nothing is stored.
    const early = await sendChunk(id, chunkSize, archive.subarray(chunkSize));
    const short = await sendChunk(id, 0, archive.subarray(0, 10));
    expect([early.status, short.status]).toEqual([409, 400]);

    const first = await sendChunk(id, 0, archive.subarray(0, chunkSize));
    expect(first.body).toMatchObject({ status: 'receiving', archive: { received: chunkSize } });
    // A resend after a lost response changes nothing.
    const resent = await sendChunk(id, 0, archive.subarray(0, chunkSize));
    expect(resent).toMatchObject({ status: 200, body: { archive: { received: chunkSize } } });

    const last = await sendChunk(id, chunkSize, archive.subarray(chunkSize));
    expect(last.body).toMatchObject({ status: 'scanning', archive: { received: archive.length } });

    const done = await pollUntilFinished(id);
    expect(done).toMatchObject({ status: 'completed', total: 2, processed: 2, failed: 0, failures: [] });
    const activities = await db.selectFrom('activity').select(['name', 'sport']).orderBy('name').execute();
    expect(activities).toEqual([
      { name: 'Gym warm-up', sport: 'workout' },
      { name: 'Watopia Figure 8', sport: 'virtual_ride' },
    ]);
    expect(existsSync(join(testApp.storageDir, 'takeouts', id, '000000.part'))).toBe(false);
    expect(existsSync(join(testApp.storageDir, 'takeouts', id, '000001.part'))).toBe(false);

    const list = await fetch(`${baseUrl}${API_PREFIX}/upload/strava/imports`, { headers });
    expect(await list.json()).toEqual({ imports: [expect.objectContaining({ importId: id, status: 'completed' })] });
  });

  it('cancels an unfinished upload, deletes its chunks, and replaces it when a new one starts', async () => {
    const archive = await makeTakeout();
    const first = await create('export_1.zip', archive.length);
    const id = first.body!.importId;
    await sendChunk(id, 0, archive.subarray(0, first.body!.archive!.chunkSize));
    expect(existsSync(join(testApp.storageDir, 'takeouts', id, '000000.part'))).toBe(true);

    const second = await create('export_1.zip', archive.length);

    const replaced = await api(`/upload/strava/imports/${id}`);
    expect(replaced.body).toMatchObject({ status: 'cancelled' });
    expect(existsSync(join(testApp.storageDir, 'takeouts', id, '000000.part'))).toBe(false);
    const cancelled = await api(`/upload/strava/imports/${second.body!.importId}/cancel`, { method: 'POST' });
    expect(cancelled.status).toBe(204);
    const late = await sendChunk(second.body!.importId, 0, archive.subarray(0, first.body!.archive!.chunkSize));
    expect(late.status).toBe(409);
  });

  it('fails a takeout sent to the other source, saying where it belongs', async () => {
    const kondis = await makeZip({ 'kondis-takeout/manifest.json': '{}' });
    const strava = await makeTakeout();

    const atStrava = await create('kondis-takeout-001.zip', kondis.length);
    await sendChunk(atStrava.body!.importId, 0, kondis);
    expect(await pollUntilFinished(atStrava.body!.importId)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('Import a Kondis takeout'),
    });

    const atKondis = await create('export_1.zip', strava.length, 'kondis');
    const chunkSize = atKondis.body!.archive!.chunkSize;
    await sendChunk(atKondis.body!.importId, 0, strava.subarray(0, chunkSize), 'kondis');
    await sendChunk(atKondis.body!.importId, chunkSize, strava.subarray(chunkSize), 'kondis');
    expect(await pollUntilFinished(atKondis.body!.importId, 'kondis')).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('Import from Strava'),
    });
    expect(await db.selectFrom('activity').select('id').execute()).toEqual([]);
  });

  it('keeps each source to its own imports', async () => {
    const strava = await create('export_1.zip', 100);
    const kondis = await create('kondis-takeout-001.zip', 100, 'kondis');

    // A new upload replaces only an unfinished upload of its own source.
    const stillReceiving = await api(`/upload/strava/imports/${strava.body!.importId}`);
    expect(stillReceiving.body).toMatchObject({ status: 'receiving' });
    // Neither source reaches the other's imports.
    const crossRead = await api(`/upload/kondis/imports/${strava.body!.importId}`);
    const crossWrite = await sendChunk(kondis.body!.importId, 0, new Uint8Array(100));
    const crossCancel = await api(`/upload/strava/imports/${kondis.body!.importId}/cancel`, { method: 'POST' });
    expect([crossRead.status, crossWrite.status, crossCancel.status]).toEqual([404, 404, 404]);

    const stravaList = await fetch(`${baseUrl}${API_PREFIX}/upload/strava/imports`, { headers });
    const kondisList = await fetch(`${baseUrl}${API_PREFIX}/upload/kondis/imports`, { headers });
    expect(await stravaList.json()).toEqual({
      imports: [expect.objectContaining({ importId: strava.body!.importId })],
    });
    expect(await kondisList.json()).toEqual({
      imports: [expect.objectContaining({ importId: kondis.body!.importId })],
    });
  });

  it('keeps imports to their owner', async () => {
    const created = await create('export_1.zip', 100);
    headers = await signIn(testApp, baseUrl);

    const read = await api(`/upload/strava/imports/${created.body!.importId}`);
    const write = await sendChunk(created.body!.importId, 0, new Uint8Array(100));
    expect([read.status, write.status]).toEqual([404, 404]);
  });
});
