import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { promiseService } from 'src/effect';
import { ImportProgressStatus, JobName, TakeoutSource } from 'src/enum';
import { DatabaseRepository } from 'src/repositories/database.repository';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { TakeoutArchiveService } from 'src/services/takeout-archive.service';
import { WorkerUploadService } from 'src/services/worker-upload.service';
import type { JobOf } from 'src/types/jobs';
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
  const setup = async ({ scanMs, batchMs }: { scanMs: number; batchMs: number }) => {
    const user = await createMediumFactory(db).newUser();
    const crypto = new NodeCryptoRepository();
    const storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, crypto);
    const takeouts = new TakeoutRepository(db);
    const sut = promiseService(
      new WorkerUploadService(
        newServiceDeps({
          cryptoRepository: crypto,
          databaseRepository: new DatabaseRepository(db),
          jobRepository: new PostgresJobRepository(db),
          storageRepository: storage,
          takeoutRepository: takeouts,
          uploadRepository: new UploadRepository(db),
        }),
      ),
    );
    const { importId } = await sut.createTakeoutImport(user.id, TakeoutSource.Strava, {
      name: 'export.zip',
      size: archive.length,
    });
    await sut.receiveTakeoutChunk(importId, user.id, TakeoutSource.Strava, 0, archive);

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

    const jobs = async <T extends JobName>(name: T) => {
      const rows = await db.selectFrom('background_job').select('payload').where('name', '=', name).execute();
      return rows.map(({ payload }) => (payload as unknown as { data: JobOf<T> }).data);
    };
    // Runs every pass that is queued, and returns how many activities were unpacked after each.
    const unpack = async (): Promise<number[]> => {
      const unpacked: number[] = [];
      for (let number = 0; number < ACTIVITIES; number += 1) {
        const queued = await jobs(JobName.TakeoutArchiveExtract);
        const job = queued.find((data) => data.pass === number);
        if (!job) {
          break;
        }
        await sut.handleTakeoutArchiveExtract(job);
        const { uploaded } = (await takeouts.get(importId, user.id))!;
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
    return { unpack, expectEachUnpackedOnce };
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
});
