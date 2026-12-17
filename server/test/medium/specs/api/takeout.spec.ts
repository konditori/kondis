import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { BlobWriter, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { FitBaseType, FitEncoder } from 'fit-file-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { API_PREFIX } from 'src/api/app';
import { createNodeApiApp, createNodeServer } from 'src/api/node';
import type { TakeoutImportStatusDto } from 'src/dtos/upload.dto';
import type { PromiseService } from 'src/effect';
import { QueueName, UserRole } from 'src/enum';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { AuthService } from 'src/services/auth.service';
import type { KondisDatabase } from 'src/types';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const MESG_FILE_ID = 0;
const MESG_SESSION = 18;
const MESG_RECORD = 20;
const FIT_SPORT_CYCLING = 2;
const FIT_SUB_SPORT_VIRTUAL_ACTIVITY = 58;

const field = (number: number, baseType: FitBaseType, size: number, value: number) => ({
  number,
  size,
  baseType,
  value,
});
const uint8 = (number: number, value: number) => field(number, FitBaseType.Uint8, 1, value);
const uint16 = (number: number, value: number) => field(number, FitBaseType.Uint16, 2, value);
const uint32 = (number: number, value: number) => field(number, FitBaseType.Uint32, 4, value);
const enumField = (number: number, value: number) => field(number, FitBaseType.Enum, 1, value);

/**
A one-minute virtual ride with power, like the file a Zwift-style server writes. The start time makes each file's
bytes, and so its checksum, distinct.
*/
const virtualRideFit = (startedAt: Date): Buffer => {
  const encoder = new FitEncoder();
  const fitTime = (offsetSeconds: number) =>
    FitEncoder.toFitTimestamp(new Date(startedAt.getTime() + offsetSeconds * 1000));
  encoder.writeMessage(MESG_FILE_ID, [enumField(0, 4), uint16(1, 255), uint32(4, fitTime(0))]);
  for (let second = 0; second <= 60; second += 10) {
    encoder.writeMessage(MESG_RECORD, [
      uint32(253, fitTime(second)),
      uint32(5, second * 8 * 100), // distance, scale 100
      uint16(7, 200 + second), // power
      uint8(3, 130), // heart_rate
      uint8(4, 88), // cadence
    ]);
  }
  encoder.writeMessage(MESG_SESSION, [
    uint32(253, fitTime(60)),
    uint32(2, fitTime(0)), // start_time
    enumField(5, FIT_SPORT_CYCLING),
    enumField(6, FIT_SUB_SPORT_VIRTUAL_ACTIVITY),
    uint32(7, 60 * 1000), // total_elapsed_time
    uint32(8, 60 * 1000), // total_timer_time
    uint32(9, 480 * 100), // total_distance
    uint16(20, 230), // avg_power
    uint16(21, 260), // max_power
  ]);
  return Buffer.from(encoder.close());
};

const makeTakeout = async (): Promise<Uint8Array> => {
  const files: Record<string, Uint8Array> = {
    'export_1/activities.csv': new TextEncoder().encode(
      [
        'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Filename,Distance',
        '11,"Dec 1, 2026, 6:00:00 PM",Watopia Figure 8,Virtual Ride,60,activities/11.fit.gz,480',
        '12,2026-12-02T07:00:00Z,Gym warm-up,Workout,900,,',
      ].join('\n'),
    ),
    'export_1/profile.csv': new TextEncoder().encode('First Name,Last Name\nStrava,Person\n'),
    'export_1/activities/11.fit.gz': gzipSync(virtualRideFit(new Date('2026-12-01T18:00:00Z'))),
    // Stored uncompressed, so the archive needs two chunks and an entry straddles them.
    'export_1/media/clip.mp4': new Uint8Array(17 * 1024 * 1024).map((_, index) => index % 251),
  };
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  for (const [name, contents] of Object.entries(files)) {
    await writer.add(name, new Uint8ArrayReader(contents), { level: name.endsWith('.mp4') ? 0 : 6 });
  }
  const archive = await writer.close();
  return new Uint8Array(await archive.arrayBuffer());
};

describe('Takeout archive API', () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let server: Server;
  let baseUrl: string;
  let auth: PromiseService<AuthService>;
  let jobs: PgBossJobRepository;
  let headers: Record<string, string>;

  const signIn = async (): Promise<Record<string, string>> => {
    const email = `takeout-${crypto.randomUUID()}@example.com`;
    const password = 'a sufficiently long password';
    await auth.create(email, 'Medium', 'Takeout', password, UserRole.User);
    const response = await fetch(`${baseUrl}${API_PREFIX}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const { accessToken } = (await response.json()) as { accessToken: string };
    return { Authorization: `Bearer ${accessToken}` };
  };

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
    auth = testApp.get(AuthService);
    jobs = testApp.get(PgBossJobRepository);
    server = createNodeServer(createNodeApiApp(testApp.app));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db, jobs);
    headers = await signIn();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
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

  it('fails an archive that is not a Strava takeout, with a reason', async () => {
    const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
    await writer.add('notes.txt', new Uint8ArrayReader(new TextEncoder().encode('hello')));
    const blob = await writer.close();
    const archive = new Uint8Array(await blob.arrayBuffer());
    const created = await create('notes.zip', archive.length);

    await sendChunk(created.body!.importId, 0, archive);

    expect(await pollUntilFinished(created.body!.importId)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('activities.csv'),
    });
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
    const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
    await writer.add('kondis-takeout/manifest.json', new Uint8ArrayReader(new TextEncoder().encode('{}')));
    const blob = await writer.close();
    const kondis = new Uint8Array(await blob.arrayBuffer());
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
    headers = await signIn();

    const read = await api(`/upload/strava/imports/${created.body!.importId}`);
    const write = await sendChunk(created.body!.importId, 0, new Uint8Array(100));
    expect([read.status, write.status]).toEqual([404, 404]);
  });
});
