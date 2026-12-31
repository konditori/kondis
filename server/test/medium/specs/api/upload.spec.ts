import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { API_PREFIX } from 'src/api/app';
import { createNodeApiApp } from 'src/api/node';
import type { ActivityUploadResponseDto } from 'src/dtos/upload.dto';
import { ActivityType, QueueName } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import type { KondisDatabase } from 'src/types';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { signIn, startTestServer, type TestServer } from 'test/medium/test-server';
import { virtualRideFit } from 'test/medium/utils';

describe('activity upload API', () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let server: TestServer;
  let baseUrl: string;
  let jobs: PgBossJobRepository;
  let activities: ActivityRepository;
  let uploads: UploadRepository;
  let headers: Record<string, string>;

  const upload = async (
    contents: Buffer,
    fields: Record<string, string> = {},
    as: Record<string, string> = headers,
    filename = 'ride.fit',
  ): Promise<{ status: number; body: ActivityUploadResponseDto }> => {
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
    return { status: response.status, body: (await response.json()) as ActivityUploadResponseDto };
  };

  const getUpload = async (uploadId: string, as: Record<string, string> = headers) => {
    const response = await fetch(`${baseUrl}${API_PREFIX}/uploads/${uploadId}`, { headers: as });
    return { status: response.status, body: (await response.json()) as ActivityUploadResponseDto };
  };

  const settle = () => jobs.waitForQueueCompletion(QueueName.BackgroundTask, QueueName.ActivityParsing);

  /**
  Poll like a client does, until the upload leaves queued and processing.
  */
  const pollUntilDone = async (uploadId: string): Promise<ActivityUploadResponseDto> => {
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
    jobs = testApp.app.jobRepository;
    activities = testApp.app.activityRepository;
    uploads = testApp.app.uploadRepository;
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
    const other = await signIn(testApp, baseUrl);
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
    const other = await signIn(testApp, baseUrl);

    const foreign = await getUpload(created.body.uploadId, other);
    const missing = await getUpload(crypto.randomUUID());

    const own = await getUpload(created.body.uploadId);
    expect(own.status).toBe(200);
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
  });
});
