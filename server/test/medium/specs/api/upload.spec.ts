import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { FitBaseType, FitEncoder } from 'fit-file-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { API_PREFIX } from 'src/api/app';
import { createNodeApiApp, createNodeServer } from 'src/api/node';
import type { PromiseService } from 'src/effect';
import { ActivityType, QueueName, UserRole } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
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

type UploadBody = {
  uploadId: string;
  status: string;
  error: string | null;
  activityId: string | null;
  externalId: string | null;
  source: string | null;
  byteSize: number;
  createdAt: string;
  queued?: boolean;
};

describe('activity upload API', () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let server: Server;
  let baseUrl: string;
  let auth: PromiseService<AuthService>;
  let jobs: PgBossJobRepository;
  let activities: ActivityRepository;
  let uploads: UploadRepository;
  let headers: Record<string, string>;

  const signIn = async (): Promise<Record<string, string>> => {
    const email = `upload-${crypto.randomUUID()}@example.com`;
    const password = 'a sufficiently long password';
    await auth.create(email, 'Medium', 'Upload', password, UserRole.User);
    const response = await fetch(`${baseUrl}${API_PREFIX}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const { accessToken } = (await response.json()) as { accessToken: string };
    return { Authorization: `Bearer ${accessToken}` };
  };

  const upload = async (
    contents: Buffer,
    fields: Record<string, string> = {},
    as: Record<string, string> = headers,
    filename = 'ride.fit',
  ): Promise<{ status: number; body: UploadBody }> => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, value);
    }
    form.append('file', new Blob([new Uint8Array(contents)]), filename);
    const response = await fetch(`${baseUrl}${API_PREFIX}/upload/activity`, {
      method: 'POST',
      headers: as,
      body: form,
    });
    return { status: response.status, body: (await response.json()) as UploadBody };
  };

  const getUpload = async (uploadId: string, as: Record<string, string> = headers) => {
    const response = await fetch(`${baseUrl}${API_PREFIX}/uploads/${uploadId}`, { headers: as });
    return { status: response.status, body: (await response.json()) as UploadBody };
  };

  const settle = () => jobs.waitForQueueCompletion(QueueName.BackgroundTask, QueueName.ActivityParsing);

  /**
  Poll like a client does, until the upload leaves queued and processing.
  */
  const pollUntilDone = async (uploadId: string): Promise<UploadBody> => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const { body } = await getUpload(uploadId);
      if (!['queued', 'processing'].includes(body.status) || Date.now() > deadline) {
        return body;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    auth = testApp.get(AuthService);
    jobs = testApp.get(PgBossJobRepository);
    activities = testApp.get(ActivityRepository);
    uploads = testApp.get(UploadRepository);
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

  it('queues a new upload, then reports the parsed activity with the metadata overrides', async () => {
    const contents = virtualRideFit(new Date('2026-12-01T18:00:00Z'));

    const created = await upload(contents, {
      externalId: 'zluggish:home:1',
      name: 'Watopia Figure 8',
      description: 'Easy spin',
      sport: ActivityType.VirtualRide,
      source: 'zluggish',
    });

    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      uploadId: expect.any(String),
      status: 'queued',
      error: null,
      activityId: null,
      externalId: 'zluggish:home:1',
      source: 'zluggish',
      byteSize: contents.length,
      createdAt: expect.any(String),
      queued: true,
    });

    await settle();
    const done = await pollUntilDone(created.body.uploadId);
    expect(done).toMatchObject({ status: 'parsed', error: null, activityId: expect.any(String) });

    const activity = await activities.getById(done.activityId!);
    expect(activity).toMatchObject({
      name: 'Watopia Figure 8',
      description: 'Easy spin',
      sport: ActivityType.VirtualRide,
      upload_id: created.body.uploadId,
    });
    expect(await uploads.getById(created.body.uploadId)).toMatchObject({ source: 'zluggish' });
  });

  it('reads the sport from the file when the client sends none', async () => {
    const created = await upload(virtualRideFit(new Date('2026-12-02T18:00:00Z')));

    await settle();
    const done = await pollUntilDone(created.body.uploadId);

    expect(done.status).toBe('parsed');
    expect(await activities.getById(done.activityId!)).toMatchObject({ sport: ActivityType.VirtualRide, name: null });
  });

  it('returns the first upload with 200 when the externalId comes again, and stores nothing new', async () => {
    const first = await upload(virtualRideFit(new Date('2026-12-03T18:00:00Z')), { externalId: 'zluggish:home:3' });
    await settle();

    const again = await upload(virtualRideFit(new Date('2026-12-03T19:00:00Z')), { externalId: 'zluggish:home:3' });

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      uploadId: first.body.uploadId,
      status: 'parsed',
      externalId: 'zluggish:home:3',
      activityId: expect.any(String),
      queued: false,
    });
    await settle();
    const { count } = await db
      .selectFrom('upload')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow();
    expect(Number(count)).toBe(1);

    const found = await fetch(`${baseUrl}${API_PREFIX}/uploads?externalId=${encodeURIComponent('zluggish:home:3')}`, {
      headers,
    });
    expect(await found.json()).toEqual({
      uploads: [expect.objectContaining({ uploadId: first.body.uploadId, externalId: 'zluggish:home:3' })],
    });
  });

  it('keeps externalIds per user', async () => {
    const other = await signIn();
    const contents = virtualRideFit(new Date('2026-12-04T18:00:00Z'));

    const mine = await upload(contents, { externalId: 'zluggish:home:4' });
    const theirs = await upload(contents, { externalId: 'zluggish:home:4' }, other);

    expect(mine.status).toBe(201);
    expect(theirs.status).toBe(201);
    expect(theirs.body.uploadId).not.toBe(mine.body.uploadId);
  });

  it('gives a byte-identical file its own id that finishes as a duplicate of the existing activity', async () => {
    const contents = virtualRideFit(new Date('2026-12-05T18:00:00Z'));
    const first = await upload(contents, { externalId: 'zluggish:home:5' });
    await settle();
    const original = await pollUntilDone(first.body.uploadId);

    const second = await upload(contents, { externalId: 'zluggish:other-instance:5' });
    await settle();
    const duplicate = await pollUntilDone(second.body.uploadId);
    const withoutExternalId = await upload(contents);
    await settle();

    expect(second.status).toBe(201);
    expect(second.body.uploadId).not.toBe(first.body.uploadId);
    expect(duplicate).toMatchObject({
      status: 'duplicate',
      error: null,
      activityId: original.activityId,
      externalId: 'zluggish:other-instance:5',
    });
    expect(await pollUntilDone(withoutExternalId.body.uploadId)).toMatchObject({
      status: 'duplicate',
      activityId: original.activityId,
      externalId: null,
    });
  });

  it('reports a file that cannot be parsed as failed, with the reason', async () => {
    const created = await upload(Buffer.from('this is not a FIT file'), { externalId: 'zluggish:home:6' });

    const done = await pollUntilDone(created.body.uploadId);

    expect(created.status).toBe(201);
    expect(done).toMatchObject({ status: 'failed', activityId: null, error: expect.any(String) });
    expect(done.error).not.toBe('');
  });

  it('answers 404 for an unknown id and for another user’s upload', async () => {
    const created = await upload(virtualRideFit(new Date('2026-12-07T18:00:00Z')));
    const other = await signIn();

    const foreign = await getUpload(created.body.uploadId, other);
    const missing = await getUpload(crypto.randomUUID());
    const foreignLookup = await fetch(`${baseUrl}${API_PREFIX}/uploads?externalId=anything`, { headers: other });

    const own = await getUpload(created.body.uploadId);
    expect(own.status).toBe(200);
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreignLookup.json()).toEqual({ uploads: [] });
  });

  it('rejects a sport outside the activity types without storing anything', async () => {
    const response = await upload(virtualRideFit(new Date('2026-12-08T18:00:00Z')), {
      externalId: 'zluggish:home:8',
      sport: 'cycling',
    });

    expect(response.status).toBe(400);
    const lookup = await fetch(`${baseUrl}${API_PREFIX}/uploads?externalId=zluggish:home:8`, { headers });
    expect(await lookup.json()).toEqual({ uploads: [] });
  });
});
