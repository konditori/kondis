import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { promiseService } from 'src/effect';
import { ImportProgressStatus, JobName, JobStatus, QueueName, TakeoutSource } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { TakeoutArchiveService } from 'src/services/takeout-archive.service';
import { WorkerUploadService } from 'src/services/worker-upload.service';
import type { JobItem, JobOf } from 'src/types/jobs';
import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// Ten batches of 16.
const ACTIVITIES = 160;

const makeTakeout = async (): Promise<Uint8Array> => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  const add = (name: string, contents: string) =>
    writer.add(name, new Uint8ArrayReader(new TextEncoder().encode(contents)));
  const rows = ['Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Filename,Distance'];
  for (let id = 1; id <= ACTIVITIES; id += 1) {
    rows.push(`${id},"Dec 1, 2026, 6:00:00 PM",Run ${id},Run,60,activities/${id}.gpx,480`);
    await add(`activities/${id}.gpx`, `<gpx>${id}</gpx>`);
  }
  await add('activities.csv', rows.join('\n'));
  return writer.close();
};

// Someone records a single activity while the archive is unpacked.
const singleUpload: JobItem = {
  name: JobName.ActivityUpload,
  data: { originalName: 'activity.gpx', storagePath: 'temporary/activity.gpx' },
};

describe(TakeoutArchiveService.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  let storageDir: string;
  let archive: Uint8Array;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-takeout-'));
    archive = await makeTakeout();
  });

  beforeEach(() => resetMediumTestDatabase(db));
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await db?.destroy();
    await rm(storageDir, { recursive: true, force: true });
  });

  // An import whose archive has arrived, on a server that takes this long to scan it and to unpack one batch.
  const setup = async ({
    scanMs,
    batchMs,
    selfHosted = true,
  }: {
    scanMs: number;
    batchMs: number;
    selfHosted?: boolean;
  }) => {
    const user = await createMediumFactory(db).newUser();
    const crypto = new NodeCryptoRepository();
    const storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, crypto);
    const takeouts = new TakeoutRepository(db);
    const jobRepository = new PostgresJobRepository(db, selfHosted);
    const sut = promiseService(
      new WorkerUploadService(
        newServiceDeps({
          activityRepository: new ActivityRepository(db),
          cryptoRepository: crypto,
          databaseRepository: new DatabaseRepository(db),
          jobRepository,
          storageRepository: storage,
          takeoutRepository: takeouts,
          uploadRepository: new UploadRepository(db),
        }),
      ),
    );
    const send = async () => {
      const created = await sut.createTakeoutImport(user.id, TakeoutSource.Strava, {
        name: 'export.zip',
        size: archive.length,
      });
      await sut.receiveTakeoutChunk(created.importId, user.id, TakeoutSource.Strava, 0, archive);
      return created.importId;
    };
    const importId = await send();

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const registerItems = takeouts.registerItems.bind(takeouts);
    vi.spyOn(takeouts, 'registerItems').mockImplementation((...args) => {
      pass(scanMs);
      return registerItems(...args);
    });
    const countQueuedFiles = takeouts.countQueuedFiles.bind(takeouts);
    vi.spyOn(takeouts, 'countQueuedFiles').mockImplementation((...args) => {
      pass(batchMs);
      return countQueuedFiles(...args);
    });
    const write = vi.spyOn(storage, 'write');

    // Another job in the queue of the import, ready to start since a minute.
    const queueWaiting = async (item: JobItem) => {
      await jobRepository.queue(item);
      await db
        .updateTable('background_job')
        .set({ start_after: sql`now() - interval '1 minute'` })
        .where('name', '=', item.name)
        .execute();
    };
    const jobs = async <T extends JobName>(name: T) => {
      const rows = await db.selectFrom('background_job').select('payload').where('name', '=', name).execute();
      return rows.map(({ payload }) => (payload as unknown as { data: JobOf<T> }).data);
    };
    // Runs every pass that is queued, and returns how many activities were unpacked after each.
    const unpack = async (id = importId): Promise<number[]> => {
      const unpacked: number[] = [];
      for (let number = 0; number < ACTIVITIES; number += 1) {
        const queued = await jobs(JobName.TakeoutArchiveExtract);
        const job = queued.find((data) => data.importId === id && data.pass === number);
        if (!job) {
          break;
        }
        await sut.handleTakeoutArchiveExtract(job);
        const { uploaded } = (await takeouts.get(id, user.id))!;
        // A pass that gets nowhere would be followed by another like it, without end.
        expect(uploaded).toBeGreaterThan(unpacked.at(-1) ?? 0);
        unpacked.push(uploaded);
      }
      return unpacked;
    };
    const expectEachUnpackedOnce = async () => {
      const parses = await jobs(JobName.ActivityParse);
      const keys = parses.map(({ takeoutItemKey }) => takeoutItemKey);
      expect(keys).toHaveLength(ACTIVITIES);
      expect(new Set(keys).size).toBe(ACTIVITIES);
      expect(write).toHaveBeenCalledTimes(ACTIVITIES);
      await expect(takeouts.get(importId, user.id)).resolves.toMatchObject({
        status: ImportProgressStatus.Processing,
        total: ACTIVITIES,
        uploaded: ACTIVITIES,
        failed: 0,
        duplicates: 0,
      });
    };
    return { sut, user, importId, send, takeouts, jobRepository, queueWaiting, jobs, unpack, expectEachUnpackedOnce };
  };

  it('stops unpacking after two minutes and goes on where it stopped in the next pass', async () => {
    const { unpack, expectEachUnpackedOnce } = await setup({ scanMs: 0, batchMs: 50 * SECOND });

    // Two batches at a time, and none is started once two minutes have gone: four in a pass.
    await expect(unpack()).resolves.toEqual([64, 128, 160]);
    await expectEachUnpackedOnce();
  });

  it('gets as far in each pass when the archive takes longer to scan than a pass may unpack', async () => {
    const { unpack, expectEachUnpackedOnce } = await setup({ scanMs: 6 * MINUTE, batchMs: 50 * SECOND });

    await expect(unpack()).resolves.toEqual([64, 128, 160]);
    await expectEachUnpackedOnce();
  });

  describe('while another job waits in the same queue', () => {
    it('lets it go first after a batch, and still unpacks every activity once', async () => {
      const { unpack, queueWaiting, expectEachUnpackedOnce } = await setup({ scanMs: 0, batchMs: SECOND });
      await queueWaiting(singleUpload);

      await expect(unpack()).resolves.toEqual([16, 32, 48, 64, 80, 96, 112, 128, 144, 160]);
      await expectEachUnpackedOnce();
    });

    it('queues the next pass behind it', async () => {
      const { sut, user, importId, jobRepository, queueWaiting } = await setup({ scanMs: 0, batchMs: SECOND });
      const [first] = await jobRepository.claimNextJobs(QueueName.BackgroundTask, 1);
      await queueWaiting(singleUpload);

      await sut.handleTakeoutArchiveExtract({ importId, userId: user.id, pass: 0 });
      await jobRepository.complete(first, JobStatus.Success);

      const next = await jobRepository.claimNextJobs(QueueName.BackgroundTask, 2);
      expect(next.map(({ name }) => name)).toEqual([JobName.ActivityUpload, JobName.TakeoutArchiveExtract]);
    });

    it('unpacks for as long as the archive took to scan, however many jobs come', async () => {
      const { unpack, queueWaiting, expectEachUnpackedOnce } = await setup({
        scanMs: 90 * SECOND,
        batchMs: 30 * SECOND,
      });
      await queueWaiting(singleUpload);

      const unpacked = await unpack();

      // Three batches of half a minute, and the one that was under way beside them.
      expect(unpacked).toEqual([64, 128, 160]);
      await expectEachUnpackedOnce();
    });

    it('unpacks on when only another import, or the activities of one, wait', async () => {
      const { user, unpack, queueWaiting, expectEachUnpackedOnce } = await setup({ scanMs: 0, batchMs: 50 * SECOND });
      const takeoutImportId = randomUUID();
      await queueWaiting({
        ...singleUpload,
        data: { ...singleUpload.data, userId: user.id, takeoutImportId, takeoutItemKey: 'activity:1' },
      } as JobItem);
      await queueWaiting({
        name: JobName.TakeoutArchiveExtract,
        data: { importId: takeoutImportId, userId: user.id, pass: 0 },
      });

      await expect(unpack()).resolves.toEqual([64, 128, 160]);
      await expectEachUnpackedOnce();
    });

    it('unpacks on in the cloud, where it holds nobody up', async () => {
      const { unpack, queueWaiting, expectEachUnpackedOnce } = await setup({
        scanMs: 0,
        batchMs: 50 * SECOND,
        selfHosted: false,
      });
      await queueWaiting(singleUpload);

      await expect(unpack()).resolves.toEqual([64, 128, 160]);
      await expectEachUnpackedOnce();
    });

    it('repeats nothing when a pass is run again after the server stopped', async () => {
      const { sut, user, importId, takeouts, jobRepository, queueWaiting, unpack, expectEachUnpackedOnce } =
        await setup({ scanMs: 0, batchMs: SECOND });
      const pass = { importId, userId: user.id, pass: 0 };
      vi.spyOn(jobRepository, 'holdsUpOthers')
        .mockResolvedValueOnce(false)
        .mockRejectedValueOnce(new Error('the server stopped'));

      await expect(sut.handleTakeoutArchiveExtract(pass)).rejects.toThrow('the server stopped');
      const before = (await takeouts.get(importId, user.id))!.uploaded;
      expect(before).toBeGreaterThan(0);
      expect(before).toBeLessThan(ACTIVITIES);

      // Run once more after it queued the pass that follows it, as when the server stopped right then.
      await queueWaiting(singleUpload);
      await sut.handleTakeoutArchiveExtract(pass);
      const unpacked = await unpack();

      expect(unpacked[0]).toBeGreaterThan(before);
      expect(unpacked.at(-1)).toBe(ACTIVITIES);
      await expectEachUnpackedOnce();
    });

    it('stops for good when the import is cancelled between two passes', async () => {
      const { sut, user, importId, takeouts, queueWaiting, jobs } = await setup({ scanMs: 0, batchMs: SECOND });
      await queueWaiting(singleUpload);
      await sut.handleTakeoutArchiveExtract({ importId, userId: user.id, pass: 0 });

      await sut.cancelTakeoutImport(importId, user.id, TakeoutSource.Strava);
      await sut.handleTakeoutArchiveExtract({ importId, userId: user.id, pass: 1 });

      const progress = await takeouts.get(importId, user.id);
      expect(progress).toMatchObject({ status: ImportProgressStatus.Cancelled, uploaded: 16 });
      expect(progress?.archive?.stored).toBe(false);
      await expect(jobs(JobName.TakeoutArchiveExtract)).resolves.toHaveLength(2);
      await expect(jobs(JobName.ActivityParse)).resolves.toHaveLength(16);
    });

    it('takes nothing from an archive that is sent a second time', async () => {
      const { user, send, takeouts, queueWaiting, jobs, unpack, expectEachUnpackedOnce } = await setup({
        scanMs: 0,
        batchMs: SECOND,
      });
      await queueWaiting(singleUpload);
      await unpack();
      await expectEachUnpackedOnce();

      const again = await send();
      await unpack(again);

      await expect(jobs(JobName.ActivityParse)).resolves.toHaveLength(ACTIVITIES);
      await expect(takeouts.get(again, user.id)).resolves.toMatchObject({
        total: ACTIVITIES,
        processed: ACTIVITIES,
        duplicates: ACTIVITIES,
        failed: 0,
      });
    });
  });
});
