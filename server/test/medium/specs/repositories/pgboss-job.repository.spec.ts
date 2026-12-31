import { sql } from 'kysely';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type PromiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityType, JobName, JobStatus, ManualJobName, QueueCommand, QueueName } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { ActivityService } from 'src/services/activity.service';
import { JobService } from 'src/services/job.service';
import { UploadService } from 'src/services/upload.service';
import type { KondisDatabase } from 'src/types';
import type { JobItem } from 'src/types/jobs';

import { createMediumFactory, makeUploadedFile } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import {
  createMediumTestDatabase,
  getTestDatabaseConfig,
  resetMediumTestDatabase,
  TEST_JOB_SCHEMA,
} from 'test/medium/test-db';
import { activityFixtures } from 'test/medium/utils';
import { createTestZip } from 'test/utils/zip';

const MISSING_UUID = 'ba5eba11-0000-4000-a000-000000000000';
const SAMPLE_GPX = Buffer.from('<gpx/>');

const uploadNamed = (name: string) => ({ originalName: name, storagePath: `temporary/${name}` });

describe(PgBossJobRepository.name, () => {
  let testApp: TestApp;
  let db: KondisDatabase;

  let jobs: PgBossJobRepository;
  let jobService: PromiseService<JobService>;
  let uploads: PromiseService<UploadService>;
  let activities: PromiseService<ActivityService>;
  let uploadRepository: UploadRepository;
  let activityRepository: ActivityRepository;
  let databaseRepository: DatabaseRepository;
  let storageRepository: FileSystemStorageRepository;
  let ownerId: string;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();

    jobs = testApp.get(PgBossJobRepository);
    jobService = testApp.get(JobService);
    uploads = testApp.get(UploadService);
    activities = testApp.get(ActivityService);
    uploadRepository = testApp.get(UploadRepository);
    activityRepository = testApp.get(ActivityRepository);
    databaseRepository = testApp.get(DatabaseRepository);
    storageRepository = testApp.get(FileSystemStorageRepository);
  }, 60_000);

  beforeEach(async () => {
    await resetMediumTestDatabase(db, jobs);
    const owner = await createMediumFactory(db).newUser();
    ownerId = owner.id;
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  describe('handler discovery', () => {
    // This fixture builder is scoped with the related tests for readability.
    // eslint-disable-next-line unicorn/consistent-function-scoping
    const buildSamples = async (ownerId: string): Promise<Record<JobName, JobItem>> => ({
      [JobName.AuthCredentialCleanup]: { name: JobName.AuthCredentialCleanup, data: {} },
      [JobName.StrengthLogImport]: {
        name: JobName.StrengthLogImport,
        data: {
          userId: ownerId,
          csv: 'workout,start,end,exercise,weight,reps,warmup,fail,checked\nSample,1796169600000,1796171400000,Squat,100,5,false,false,1796170500000',
        },
      },
      [JobName.StrengthRecordsRecompute]: { name: JobName.StrengthRecordsRecompute, data: { userId: ownerId } },
      [JobName.ActivityUpload]: {
        name: JobName.ActivityUpload,
        data: {
          userId: ownerId,
          originalName: 'sample.gpx',
          storagePath: 'temporary/sample.gpx',
          checksum: await new NodeCryptoRepository().sha256(SAMPLE_GPX),
        },
      },
      [JobName.ActivityMetricCompute]: {
        name: JobName.ActivityMetricCompute,
        data: { id: MISSING_UUID },
      },
      [JobName.ActivityBestEffortCompute]: {
        name: JobName.ActivityBestEffortCompute,
        data: { id: MISSING_UUID },
      },
      [JobName.ActivityBestEffortRank]: { name: JobName.ActivityBestEffortRank, data: {} },
      [JobName.ActivityRouteMatchCompute]: {
        name: JobName.ActivityRouteMatchCompute,
        data: { id: MISSING_UUID },
      },
      [JobName.ActivityParse]: { name: JobName.ActivityParse, data: { id: MISSING_UUID } },
      [JobName.ActivityParseQueueAll]: { name: JobName.ActivityParseQueueAll, data: { force: false } },
      [JobName.ActivityDelete]: { name: JobName.ActivityDelete, data: { id: MISSING_UUID } },
      [JobName.ActivityImageIngest]: {
        name: JobName.ActivityImageIngest,
        data: {
          imageId: MISSING_UUID,
          uploadId: MISSING_UUID,
          storagePath: 'temporary/missing.jpg',
          originalName: 'missing.jpg',
          checksum: 'missing',
        },
      },
      [JobName.ActivityImageAttach]: {
        name: JobName.ActivityImageAttach,
        data: { uploadId: MISSING_UUID, images: [] },
      },
      [JobName.ActivityVideoIngest]: {
        name: JobName.ActivityVideoIngest,
        data: { videoId: MISSING_UUID },
      },
      [JobName.ActivityVideoCollect]: {
        name: JobName.ActivityVideoCollect,
        data: { videoId: MISSING_UUID, polls: 0 },
      },
      [JobName.ActivityImageGenerateThumbnails]: {
        name: JobName.ActivityImageGenerateThumbnails,
        data: { id: MISSING_UUID },
      },
      [JobName.ActivityImageGenerateQueueAll]: { name: JobName.ActivityImageGenerateQueueAll, data: { force: false } },
      [JobName.UserAvatarUpload]: {
        name: JobName.UserAvatarUpload,
        data: { userId: MISSING_UUID, storagePath: 'temporary/missing.jpg' },
      },
      [JobName.FileDelete]: { name: JobName.FileDelete, data: { paths: [] } },
      [JobName.TemporaryFileCleanup]: { name: JobName.TemporaryFileCleanup, data: {} },
      [JobName.TakeoutArchiveExtract]: {
        name: JobName.TakeoutArchiveExtract,
        data: { importId: MISSING_UUID, userId: ownerId, pass: 0 },
      },
      [JobName.StravaExport]: {
        name: JobName.StravaExport,
        data: { activityId: MISSING_UUID, userId: ownerId },
      },
      [JobName.DataExportBuild]: {
        name: JobName.DataExportBuild,
        data: { exportId: MISSING_UUID, pass: 0 },
      },
      [JobName.DataExportCleanup]: { name: JobName.DataExportCleanup, data: {} },
      [JobName.StrengthTakeoutImport]: {
        name: JobName.StrengthTakeoutImport,
        data: { userId: MISSING_UUID, storagePath: 'temporary/missing.json' },
      },
      [JobName.ActivityManualCreate]: {
        name: JobName.ActivityManualCreate,
        data: {
          id: MISSING_UUID,
          userId: ownerId,
          activitySport: ActivityType.Run,
          startedAt: '2024-01-01T00:00:00.000Z',
          elapsedTime: 60,
        },
      },
    });

    it('binds a handler to every job name', async () => {
      await storageRepository.write('temporary/sample.gpx', SAMPLE_GPX);
      await storageRepository.write(
        'temporary/empty.zip',
        createTestZip({ 'activities.csv': Buffer.from('Activity ID,Filename\n') }),
      );

      for (const item of Object.values(await buildSamples(ownerId))) {
        await expect(jobService.execute(item)).resolves.toSatisfy((status) =>
          Object.values(JobStatus).includes(status as JobStatus),
        );
      }
    });

    it('accepts every ranking refresh request and coalesces queued duplicates', async () => {
      await jobs.pause(QueueName.ActivityRanking);

      try {
        await jobs.empty(QueueName.ActivityRanking);
        await jobs.queueAll([
          { name: JobName.ActivityBestEffortRank, data: {} },
          { name: JobName.ActivityBestEffortRank, data: {} },
          { name: JobName.ActivityBestEffortRank, data: {} },
        ]);

        const initialCounts = await jobs.getJobCounts(QueueName.ActivityRanking);
        expect(initialCounts.queued).toBe(3);

        await expect(jobs.takeQueued(JobName.ActivityBestEffortRank)).resolves.toHaveLength(3);
        const finalCounts = await jobs.getJobCounts(QueueName.ActivityRanking);
        expect(finalCounts.queued).toBe(0);
      } finally {
        await jobs.empty(QueueName.ActivityRanking);
        await jobs.resume(QueueName.ActivityRanking);
      }
    });

    it('runs one ranking refresh when a bulk operation queues many requests', async () => {
      await jobs.pause(QueueName.ActivityRanking);
      const refresh = vi.spyOn(activityRepository, 'refreshBestEffortRankings');

      try {
        await jobs.empty(QueueName.ActivityRanking);
        await jobs.queueAll(
          Array.from({ length: 50 }, () => ({
            name: JobName.ActivityBestEffortRank,
            data: {},
          })),
        );

        await jobs.resume(QueueName.ActivityRanking);
        await jobs.waitForQueueCompletion(QueueName.ActivityRanking);

        expect(refresh).toHaveBeenCalledTimes(1);
        await expect(jobs.getJobCounts(QueueName.ActivityRanking)).resolves.toMatchObject({
          active: 0,
          queued: 0,
          failed: 0,
        });
      } finally {
        refresh.mockRestore();
        await jobs.empty(QueueName.ActivityRanking);
        await jobs.resume(QueueName.ActivityRanking);
      }
    });
  });

  describe('holdsUpOthers', () => {
    it('tells of a job that waits in the same queue, but not of the parts of an import', async () => {
      await jobs.pause(QueueName.BackgroundTask);
      const startWorker = vi.spyOn(jobs as unknown as { startWorker(): Promise<void> }, 'startWorker');
      startWorker.mockResolvedValue();
      const asked = (seconds = 0) => jobs.holdsUpOthers(JobName.TakeoutArchiveExtract, seconds);

      try {
        await jobs.queueAll([
          { name: JobName.TakeoutArchiveExtract, data: { importId: MISSING_UUID, userId: ownerId, pass: 0 } },
          { name: JobName.ActivityUpload, data: { ...uploadNamed('imported.fit'), takeoutImportId: MISSING_UUID } },
        ]);
        // The worker stays stopped here, so the jobs wait as they do when every slot is taken.
        await sql`DELETE FROM background_queue_pause`.execute(db);
        await expect(asked()).resolves.toBe(false);

        await jobs.queue({ name: JobName.ActivityUpload, data: uploadNamed('run.fit') });
        await expect(asked()).resolves.toBe(true);
        await expect(asked(60)).resolves.toBe(false);

        await jobs.pause(QueueName.BackgroundTask);
        await expect(asked()).resolves.toBe(false);
      } finally {
        startWorker.mockRestore();
        await jobs.empty(QueueName.BackgroundTask);
        await jobs.resume(QueueName.BackgroundTask);
      }
    });
  });

  describe('delayed jobs', () => {
    it('keeps a job that was put off until its time, and a queue with one has not completed', async () => {
      const refresh = vi.spyOn(activityRepository, 'refreshBestEffortRankings');

      try {
        await jobs.empty(QueueName.ActivityRanking);
        await jobs.queue({ name: JobName.ActivityBestEffortRank, data: {} }, { delaySeconds: 2 });

        await expect(jobs.getJobCounts(QueueName.ActivityRanking)).resolves.toMatchObject({ deferred: 1, ready: 0 });
        // A job that waits for a later time is not one that is about to run.
        await expect(jobs.countUnfinished([JobName.ActivityBestEffortRank], 5)).resolves.toBe(0);
        expect(jobs.startsDelayedJobsOnTime()).toBe(true);
        expect(refresh).not.toHaveBeenCalled();

        await jobs.waitForQueueCompletion(QueueName.ActivityRanking);

        expect(refresh).toHaveBeenCalledTimes(1);
      } finally {
        refresh.mockRestore();
        await jobs.empty(QueueName.ActivityRanking);
      }
    });
  });

  describe('end to end', () => {
    it('deletes the activity, the upload and the file', async () => {
      const fixture = activityFixtures.hindasRun;
      const contents = await readFile(fixture.path);
      await uploads.submitActivityUpload(makeUploadedFile(fixture.filename, contents), ownerId, {});
      await jobs.waitForQueueCompletion(QueueName.BackgroundTask, QueueName.ActivityParsing);

      const uploaded = await uploadRepository.getByChecksum(await new NodeCryptoRepository().sha256(contents));
      const uploadId = uploaded!.id;

      const activity = await activityRepository.getByUploadId(uploadId);
      expect(activity).toBeDefined();

      const upload = await uploadRepository.getById(uploadId);
      const storedFile = resolve(testApp.storageDir, upload!.storage_path);
      expect(existsSync(storedFile)).toBe(true);

      await jobs.queue({ name: JobName.ActivityDelete, data: { id: activity!.id } });
      // The file delete is a follow-up job enqueued inside the delete transaction, so both
      // queues have to settle before the filesystem reflects the change.
      await jobs.waitForQueueCompletion(QueueName.BackgroundTask, QueueName.Storage);

      expect(await uploadRepository.getById(uploadId)).toBeUndefined();
      expect(await activityRepository.getById(activity!.id)).toBeUndefined();
      expect(existsSync(storedFile)).toBe(false);
    });
  });

  describe('transactional enqueue', () => {
    it('discards the job when the transaction rolls back', async () => {
      await expect(
        databaseRepository.withTransaction(async (trx) => {
          await jobs.queue(
            { name: JobName.FileDelete, data: { paths: ['does/not/matter.fit'] } },
            { transaction: trx },
          );
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');

      // Nothing was committed, so there is nothing for a worker to have picked up. Anything
      // other than zero here would mean the enqueue escaped the transaction.
      const counts = await jobs.getJobCounts(QueueName.Storage);
      expect(counts.total).toBe(0);
    });

    it('commits the job with the row it belongs to', async () => {
      const before = await jobs.getJobCounts(QueueName.Storage);

      await databaseRepository.withTransaction(async (trx) => {
        await jobs.queue({ name: JobName.FileDelete, data: { paths: [] } }, { transaction: trx });
      });

      await jobs.waitForQueueCompletion(QueueName.Storage);

      const after = await jobs.getJobCounts(QueueName.Storage);
      expect(after.total).toBe(before.total + 1);
    }, 20_000);
  });

  describe('temporary file references', () => {
    it('reports paths held by pending jobs so cleanup can preserve them', async () => {
      await jobs.pause(QueueName.BackgroundTask);

      try {
        await jobs.queueAll([
          {
            name: JobName.ActivityUpload,
            data: {
              originalName: 'run.fit',
              storagePath: 'temporary/run.fit',
              checksum: 'a'.repeat(64),
            },
          },
          { name: JobName.ActivityVideoIngest, data: { videoId: MISSING_UUID, parts: ['temporary/ride.mp4'] } },
        ]);

        await expect(jobs.getReferencedTemporaryPaths()).resolves.toEqual(
          new Set(['temporary/run.fit', 'temporary/ride.mp4']),
        );
      } finally {
        await jobs.empty(QueueName.BackgroundTask);
        await jobs.resume(QueueName.BackgroundTask);
      }
    });
  });

  describe('deduplication', () => {
    it('keeps disk-backed activity uploads with no checksum distinct', async () => {
      await jobs.pause(QueueName.BackgroundTask);

      try {
        await jobs.queueAll([
          {
            name: JobName.ActivityUpload,
            data: { originalName: 'one.fit', storagePath: 'temporary/one.fit' },
          },
          {
            name: JobName.ActivityUpload,
            data: { originalName: 'two.fit', storagePath: 'temporary/two.fit' },
          },
        ]);

        const counts = await jobs.getJobCounts(QueueName.BackgroundTask);
        expect(counts.queued).toBe(2);
      } finally {
        await jobs.empty(QueueName.BackgroundTask);
        await jobs.resume(QueueName.BackgroundTask);
      }
    });

    it('does not queue a second parse while one is pending', async () => {
      await jobs.pause(QueueName.ActivityParsing);

      try {
        const upload = await uploadRepository.create({
          checksum: 'deadbeef'.repeat(8),
          original_name: 'x.fit',
          byte_size: 1,
          storage_path: 'de/ad/deadbeef.fit',
          user_id: ownerId,
        });

        const item = { name: JobName.ActivityParse, data: { id: upload.id } } as const;
        await jobs.queue(item);
        await jobs.queue(item);
        await jobs.queue(item);

        const counts = await jobs.getJobCounts(QueueName.ActivityParsing);
        expect(counts.queued).toBe(1);
      } finally {
        await jobs.resume(QueueName.ActivityParsing);
      }
    });
  });

  describe('fan-out', () => {
    it('drains an existing backlog without waiting for another notification', async () => {
      await jobs.pause(QueueName.Storage);

      try {
        await jobs.queueAll(
          Array.from({ length: 26 }, () => ({
            name: JobName.FileDelete,
            data: { paths: [] },
          })),
        );

        const counts = await jobs.getJobCounts(QueueName.Storage);
        expect(counts.queued).toBe(26);
        await jobs.resume(QueueName.Storage);

        await Promise.race([
          jobs.waitForQueueCompletion(QueueName.Storage),
          delay(5000).then(() => {
            throw new Error('Storage queue did not drain its existing backlog within 5 seconds');
          }),
        ]);
      } finally {
        await jobs.empty(QueueName.Storage);
        await jobs.resume(QueueName.Storage);
      }
    });

    it('queues a parse for every upload that never produced an activity', async () => {
      await jobs.pause(QueueName.ActivityParsing);

      try {
        for (let index = 0; index < 3; index++) {
          await uploadRepository.create({
            checksum: String(index).repeat(64),
            original_name: `${index}.fit`,
            byte_size: 1,
            storage_path: `${index}/${index}.fit`,
            user_id: ownerId,
          });
        }

        const status = await activities.handleActivityParseQueueAll({ force: false });
        expect(status).toBe(JobStatus.Success);

        const counts = await jobs.getJobCounts(QueueName.ActivityParsing);
        expect(counts.queued).toBe(3);
      } finally {
        await jobs.resume(QueueName.ActivityParsing);
      }
    });
  });

  describe('administration', () => {
    it('reports counts for every queue', async () => {
      const status = await jobService.getAllJobStatus();

      expect(Object.keys(status).sort()).toEqual(Object.values(QueueName).sort());
      for (const queue of Object.values(QueueName)) {
        expect(status[queue].jobCounts.active).toBe(0);
        expect(status[queue].queueStatus.paused).toBe(false);
      }
    });

    it('pauses, empties and resumes a queue', async () => {
      const paused = await jobService.handleCommand(QueueName.ActivityParsing, QueueCommand.Pause);
      expect(paused.queueStatus.paused).toBe(true);

      const upload = await uploadRepository.create({
        checksum: 'a'.repeat(64),
        original_name: 'a.fit',
        byte_size: 1,
        storage_path: 'a/a.fit',
        user_id: ownerId,
      });
      await jobs.queue({ name: JobName.ActivityParse, data: { id: upload.id } });

      const queued = await jobService.handleCommand(QueueName.ActivityParsing, QueueCommand.Empty);
      expect(queued.jobCounts.queued).toBe(0);

      const resumed = await jobService.handleCommand(QueueName.ActivityParsing, QueueCommand.Resume);
      expect(resumed.queueStatus.paused).toBe(false);
    });

    it('honours a pause that another process stores, until it is resumed there', async () => {
      const api = new PgBossJobRepository({ database: getTestDatabaseConfig() }, false);
      try {
        await api.pause(QueueName.Storage);
        await expect(jobs.isPaused(QueueName.Storage)).resolves.toBe(true);
        // The process with the workers looks once a second.
        await delay(1500);
        await jobs.queue({ name: JobName.FileDelete, data: { paths: [] } });
        await delay(1500);
        await expect(jobs.getJobCounts(QueueName.Storage)).resolves.toMatchObject({ ready: 1, active: 0 });

        await api.resume(QueueName.Storage);
        await jobs.waitForQueueCompletion(QueueName.Storage);
        await expect(jobs.isPaused(QueueName.Storage)).resolves.toBe(false);
      } finally {
        await api.stop();
      }
    }, 20_000);

    it('counts and lists a job that failed for good once', async () => {
      await jobs.pause(QueueName.Storage);
      try {
        await jobs.queue({ name: JobName.FileDelete, data: { paths: [] } });
        // As pg-boss leaves a job that ran out of retries: failed, with a copy in the dead-letter queue.
        const failed = sql.ref(`${TEST_JOB_SCHEMA}.job`);
        await sql`UPDATE ${failed} SET state = 'failed' WHERE name = ${QueueName.Storage}`.execute(db);
        await sql`
          INSERT INTO ${failed} (name, data, source_name, source_id)
          SELECT name || '.deadLetter', data, name, id FROM ${failed} WHERE name = ${QueueName.Storage}
        `.execute(db);

        await expect(jobs.getJobCounts(QueueName.Storage)).resolves.toMatchObject({ failed: 1 });
        const counts = await jobs.getAllJobCounts();
        expect(counts[QueueName.Storage].failed).toBe(1);
        await expect(jobs.getJobHistory(10)).resolves.toMatchObject({ jobs: [{ status: 'failed' }], total: 1 });

        // Once pg-boss has cleared the failed job away, its copy stands for it.
        await sql`DELETE FROM ${failed} WHERE name = ${QueueName.Storage}`.execute(db);
        await expect(jobs.getJobCounts(QueueName.Storage)).resolves.toMatchObject({ failed: 1 });
        await expect(jobs.getJobHistory(10)).resolves.toMatchObject({ jobs: [{ status: 'failed' }], total: 1 });
      } finally {
        await jobs.clearFailed(QueueName.Storage);
        await jobs.resume(QueueName.Storage);
      }
    });

    it('runs a manual job', async () => {
      await jobService.create(ManualJobName.ReparseFailedUploads);
      await jobs.waitForQueueCompletion(QueueName.BackgroundTask);

      const counts = await jobs.getJobCounts(QueueName.BackgroundTask);
      expect(counts.total).toBeGreaterThan(0);
      expect(counts.failed).toBe(0);
    }, 20_000);

    it('keeps recent job names, outcomes and timings for the admin history', async () => {
      await jobs.queue({ name: JobName.FileDelete, data: { paths: [] } });
      await jobs.waitForQueueCompletion(QueueName.Storage);

      const history = await jobs.getJobHistory(10);
      expect(history.jobs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: JobName.FileDelete,
            queue: QueueName.Storage,
            status: 'succeeded',
            attempt: 1,
            startedAt: expect.any(String),
            finishedAt: expect.any(String),
            durationMs: expect.any(Number),
          }),
        ]),
      );
    });
  });
});
