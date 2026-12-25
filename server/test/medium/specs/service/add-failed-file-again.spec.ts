import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { promiseService, runEffect } from 'src/effect';
import { ActivityType, ImportProgressStatus, JobName, QueueName, TakeoutSource } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { GpxRepository } from 'src/repositories/gpx.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';

import { NoopRealtimeRepository } from 'src/repositories/noop-realtime.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { ActivityService } from 'src/services/activity.service';
import { JobService } from 'src/services/job.service';
import { PostgresJobService } from 'src/services/postgres-job.service';
import { UploadService } from 'src/services/upload.service';
import { WorkerUploadService } from 'src/services/worker-upload.service';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory, makeUploadedFile } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const FILE_NAME = 'run.gpx';
const RUN = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>running</type><trkseg>
${Array.from({ length: 30 }, (_, i) => `<trkpt lat="${57.7 + i * 0.001}" lon="12.47"><time>${new Date(Date.UTC(2024, 4, 1, 8, 0, i * 30)).toISOString()}</time></trkpt>`).join('\n')}
</trkseg></trk></gpx>`);
const BROKEN = Buffer.from('this is not a GPX file');

describe.each([
  ['Node', UploadService],
  ['Worker', WorkerUploadService],
] as const)('adding a file again with the %s upload service', (_name, Service) => {
  let db: KondisDatabase;
  let storageDir: string;
  let storage: FileSystemStorageRepository;
  let uploads: UploadRepository;
  let takeouts: TakeoutRepository;
  let queues: PostgresJobService;
  let userId: string;

  const createService = () => {
    const crypto = new NodeCryptoRepository();
    storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, crypto);
    uploads = new UploadRepository(db);
    takeouts = new TakeoutRepository(db);
    const jobRepository = new PostgresJobRepository(db);
    const realtime = new NoopRealtimeRepository();
    const deps = newServiceDeps({
      activityRepository: new ActivityRepository(db),
      cryptoRepository: crypto,
      databaseRepository: new DatabaseRepository(db),
      eventRepository: realtime,
      gpxRepository: new GpxRepository(new ConsoleLogger({ logLevels: [] })),
      jobRepository,
      storageRepository: storage,
      takeoutRepository: takeouts,
      uploadRepository: uploads,
    });
    const service = new Service(deps);
    const activities = new ActivityService(deps);
    const jobs = new JobService(deps, {
      [JobName.ActivityUpload]: service.handleActivityUpload.bind(service),
      [JobName.ActivityParse]: activities.handleActivityParse.bind(activities),
    });
    queues = new PostgresJobService(jobRepository, jobs.execute.bind(jobs), {
      hasHandler: jobs.hasHandler.bind(jobs),
      consumers: ['worker', 'node'],
      realtime,
      takeout: takeouts,
      uploads,
    });
    return promiseService(service);
  };
  let sut: ReturnType<typeof createService>;

  const runOnce = (queue: QueueName) => runEffect(queues.runQueue(queue, { lingerMs: 0 }));
  const unfinishedParses = () =>
    db
      .selectFrom('background_job')
      .select(['state', 'retry_count'])
      .where('name', '=', JobName.ActivityParse)
      .where('state', 'in', ['created', 'retry', 'active'])
      .execute();
  // Runs the parses until none is left to be tried again, without the waits in between.
  const finishParses = async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await runOnce(QueueName.ActivityParsing);
      const unfinished = await unfinishedParses();
      if (unfinished.length === 0) {
        return;
      }
      await db
        .updateTable('background_job')
        .set({ start_after: new Date(0) })
        .where('state', '=', 'retry')
        .execute();
    }
    throw new Error('The parses never finished');
  };
  const add = async (contents: Buffer, owner = userId, name?: string) => {
    const { upload } = await sut.submitActivityUpload(makeUploadedFile(FILE_NAME, contents), owner, { name });
    await runOnce(QueueName.BackgroundTask);
    return upload.uploadId;
  };
  // An upload whose every attempt failed because its file was gone.
  const addAndLose = async (owner = userId) => {
    const id = await add(RUN, owner);
    const upload = await uploads.getById(id);
    await storage.delete(upload!.storage_path);
    await finishParses();
    await expect(sut.getActivityUpload(id, owner)).resolves.toMatchObject({ status: 'failed', activityId: null });
    return id;
  };

  // The server dies while it parses, and its jobs are found again once their leases have ended.
  const dieWhileParsing = async () => {
    await db
      .updateTable('background_job')
      .set({ start_after: new Date(0) })
      .where('state', '=', 'retry')
      .execute();
    await new PostgresJobRepository(db).claimNextJobs(QueueName.ActivityParsing, 10, ['worker', 'node']);
    await db
      .updateTable('background_job')
      .set({ lease_expires_at: new Date(0) })
      .where('state', '=', 'active')
      .execute();
    await runEffect(queues.reclaimStaleJobs());
  };
  const parses = async () => {
    const { rows } = await sql<{ state: string; lost: number | null }>`
      SELECT state, (output ->> 'lost')::int AS lost FROM background_job
      WHERE name = ${JobName.ActivityParse} ORDER BY created_on
    `.execute(db);
    return rows;
  };

  beforeAll(async () => {
    db = createMediumTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-add-again-'));
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    ({ id: userId } = await createMediumFactory(db).newUser());
    sut = createService();
  });

  afterAll(async () => {
    await db?.destroy();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('parses a file whose earlier upload failed', async () => {
    const first = await addAndLose();

    const second = await add(RUN, userId, 'Second try');
    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({ status: 'processing', error: null });
    await finishParses();

    const done = await sut.getActivityUpload(second, userId);
    expect(done).toMatchObject({ status: 'parsed', error: null, activityId: expect.any(String) });
    await expect(sut.getActivityUpload(first, userId)).resolves.toMatchObject({
      status: 'parsed',
      activityId: done.activityId,
    });
    await expect(db.selectFrom('activity').select(['name', 'upload_id']).execute()).resolves.toEqual([
      { name: 'Second try', upload_id: first },
    ]);
    await expect(db.selectFrom('upload').select('id').execute()).resolves.toEqual([{ id: first }]);
  });

  it('fails once more when the file is broken, and leaves nothing to run', async () => {
    await add(BROKEN);
    await finishParses();

    const second = await add(BROKEN);
    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({ status: 'processing' });
    await finishParses();

    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/./),
      activityId: null,
    });
    await runOnce(QueueName.BackgroundTask);
    await expect(unfinishedParses()).resolves.toEqual([]);
  });

  it('parses a file that was given up because the server kept dying, with all its tries again', async () => {
    const first = await add(RUN);
    for (let death = 0; death < 3; death += 1) {
      await dieWhileParsing();
    }
    await expect(parses()).resolves.toEqual([{ state: 'failed', lost: 3 }]);
    await expect(sut.getActivityUpload(first, userId)).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringContaining('could not finish reading this file'),
    });

    const second = await add(RUN);
    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({ status: 'processing', error: null });
    await expect(parses()).resolves.toEqual([
      { state: 'failed', lost: 3 },
      { state: 'created', lost: null },
    ]);
    await dieWhileParsing();
    await expect(parses()).resolves.toEqual([
      { state: 'failed', lost: 3 },
      { state: 'retry', lost: 1 },
    ]);
    await finishParses();

    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({
      status: 'parsed',
      error: null,
      activityId: expect.any(String),
    });
  });

  it('leaves the work to a failed parse that is still to be tried again', async () => {
    await add(BROKEN);
    await runOnce(QueueName.ActivityParsing);
    await expect(unfinishedParses()).resolves.toEqual([{ state: 'retry', retry_count: 1 }]);

    const second = await add(BROKEN);

    await expect(unfinishedParses()).resolves.toEqual([{ state: 'retry', retry_count: 1 }]);
    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({ status: 'processing' });
    await finishParses();
    await expect(sut.getActivityUpload(second, userId)).resolves.toMatchObject({ status: 'failed' });
  });

  it('keeps a file that waits for its parse or has its activity a duplicate', async () => {
    await add(RUN);
    const whileWaiting = await add(RUN);
    await expect(unfinishedParses()).resolves.toEqual([{ state: 'created', retry_count: 0 }]);
    await expect(sut.getActivityUpload(whileWaiting, userId)).resolves.toMatchObject({ status: 'processing' });
    await finishParses();

    const afterwards = await add(RUN);

    await expect(unfinishedParses()).resolves.toEqual([]);
    for (const id of [whileWaiting, afterwards]) {
      await expect(sut.getActivityUpload(id, userId)).resolves.toMatchObject({
        status: 'duplicate',
        activityId: expect.any(String),
      });
    }
    await expect(db.selectFrom('activity').select('id').execute()).resolves.toHaveLength(1);
  });

  it('does not touch the failed copy of another user', async () => {
    const { id: otherId } = await createMediumFactory(db).newUser();
    const theirs = await addAndLose(otherId);
    const before = await uploads.getById(theirs);

    const mine = await add(RUN);
    await finishParses();

    await expect(sut.getActivityUpload(mine, userId)).resolves.toMatchObject({ status: 'parsed' });
    await expect(uploads.getById(theirs)).resolves.toEqual(before);
  });

  it('parses an earlier failed file of a takeout, whose import still ends', async () => {
    await addAndLose();
    const { importId } = await sut.createTakeoutImport(userId, TakeoutSource.Strava, { name: 'export.zip', size: 1 });
    const metadata = {
      itemKey: 'activity:run.gpx',
      kind: 'activity' as const,
      originalName: FILE_NAME,
      name: 'From the archive',
      description: null,
      sport: ActivityType.TrailRun,
      tags: [],
    };
    await sut.scanTakeoutImport(importId, userId, { items: [metadata] });

    await sut.submitTakeoutActivities(importId, userId, [{ metadata, file: makeUploadedFile(FILE_NAME, RUN) }]);
    await sut.finalizeTakeoutImport(importId, userId, 0);
    await runOnce(QueueName.BackgroundTask);
    await finishParses();

    await expect(takeouts.get(importId, userId)).resolves.toMatchObject({
      status: ImportProgressStatus.Completed,
      processed: 1,
      duplicates: 1,
      failed: 0,
    });
    await expect(db.selectFrom('activity').select(['name', 'sport']).execute()).resolves.toEqual([
      { name: 'From the archive', sport: ActivityType.TrailRun },
    ]);
  });
});
