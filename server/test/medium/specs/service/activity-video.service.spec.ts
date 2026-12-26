import { Effect } from 'effect';
import { sql } from 'kysely';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { StorageRepository } from 'src/contracts/storage.repository';
import { UnsupportedVideoError, type VideoProcessor, type VideoTask } from 'src/contracts/video-processor';
import { promiseService } from 'src/effect';
import { JobName, QueueName } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { R2StorageRepository, type R2BucketBinding } from 'src/repositories/cloudflare/r2-storage.repository';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { NoopRealtimeRepository } from 'src/repositories/noop-realtime.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { PostgresTransactionRepository } from 'src/repositories/postgres-transaction.repository';
import { ActivityVideoService } from 'src/services/activity-video.service';
import { PostgresJobService } from 'src/services/postgres-job.service';
import { StorageService } from 'src/services/storage.service';
import { WorkerActivityImageService } from 'src/services/worker-activity-image.service';
import type { KondisDatabase, KondisTransaction } from 'src/types';
import type { JobItem } from 'src/types/jobs';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const CLIP = Buffer.from('a clip of the finish line');

const newBucket = (): R2BucketBinding => {
  const objects = new Map<string, Uint8Array>();
  const uploaded = new Date();
  const opened = (key: string) => {
    const value = objects.get(key);
    return Promise.resolve(
      value ? { body: new Response(value as unknown as BodyInit).body, size: value.byteLength, uploaded } : null,
    );
  };
  return {
    delete: (key) => Promise.resolve(void objects.delete(key)),
    get: opened,
    head: opened,
    list: ({ prefix = '' } = {}) =>
      Promise.resolve({
        objects: [...objects]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ key, uploaded, size: value.byteLength })),
        truncated: false,
      }),
    put: async (key, value) => {
      objects.set(key, new Uint8Array(await new Response(value as unknown as BodyInit).arrayBuffer()));
    },
  };
};

// The files a ready video has.
const filesOf = (videoId: string) => {
  const shard = videoId.replaceAll('-', '');
  const folder = `images/${shard.slice(0, 2)}/${shard.slice(2, 4)}/${videoId}`;
  return ['original.mov', 'preview.jpg', 'thumbnail.webp', 'video.mp4'].map((name) => `${folder}/${name}`);
};

// Runs `action` the first time a file whose path matches is written.
const once = (pattern: RegExp, action: () => Promise<unknown>) => {
  let done = false;
  return async (path: string) => {
    if (done || !pattern.test(path)) {
      return;
    }
    done = true;
    await action();
  };
};

describe(ActivityVideoService.name, () => {
  let db: KondisDatabase;
  let storageDir: string;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-video-'));
  });
  afterEach(() => rm(storageDir, { recursive: true, force: true }));
  afterAll(async () => {
    await db?.destroy();
  });

  const storages: Record<string, () => StorageRepository> = {
    filesystem: () =>
      new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, new NodeCryptoRepository()),
    R2: () => new R2StorageRepository(newBucket()),
  };

  const setup = async (kind: string) => {
    const storage = storages[kind]();
    const media = new MediaRepository(db);
    const jobs = new PostgresJobRepository(db, true);
    const transactions = new PostgresTransactionRepository(db);
    // What happens at a moment a test chooses, and how the storage and database fail.
    const during: { write?: (path: string) => Promise<void>; written?: (path: string) => Promise<void> } = {};
    const writeStream = storage.writeStream.bind(storage);
    storage.writeStream = async (path, contents, size) => {
      await during.write?.(path);
      await writeStream(path, contents, size);
      await during.written?.(path);
    };
    let task: VideoTask | undefined;
    const part = { bytes: 5, width: 720, height: 1280, mimeType: 'video/mp4' };
    const videos: VideoProcessor = {
      submit: async (_id, source) => {
        await new Response(source).arrayBuffer();
        task = {
          state: 'done',
          result: {
            durationMs: 1000,
            width: 720,
            height: 1280,
            copied: false,
            parts: { video: part, preview: part, thumbnail: part },
          },
        };
        return { durationMs: 1000, width: 720, height: 1280 };
      },
      status: () => Promise.resolve(task),
      output: (_id, name) => Promise.resolve({ stream: new Response(name).body!, size: name.length }),
      remove: () => Promise.resolve(),
    };
    const deps = newServiceDeps({
      activityRepository: new ActivityRepository(db),
      cryptoRepository: new NodeCryptoRepository(),
      databaseRepository: transactions,
      eventRepository: new NoopRealtimeRepository(),
      jobRepository: jobs,
      mediaRepository: media,
      storageRepository: storage,
    });
    const service = new ActivityVideoService(deps, videos);
    const images = promiseService(new WorkerActivityImageService(deps));
    const files = new StorageService(deps);
    const runner = promiseService(
      new PostgresJobService(
        jobs,
        (item: JobItem) => {
          switch (item.name) {
            case JobName.ActivityVideoIngest: {
              return service.handleIngest(item.data);
            }
            case JobName.ActivityVideoCollect: {
              return service.handleCollect(item.data);
            }
            case JobName.FileDelete: {
              return files.handleFileDelete(item.data);
            }
            default: {
              return Effect.die(new Error(`Unexpected job ${item.name}`));
            }
          }
        },
        { hasHandler: () => true, consumers: ['node', 'worker'] },
      ),
    );
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const activityId = await factory.newActivity(user.id, new Date('2026-06-01T08:00:00.000Z'), 'with videos');

    const upload = async (contents = CLIP, activity = activityId) => {
      const sut = promiseService(service);
      const { video } = await sut.createUpload(
        activity,
        { filename: 'finish.mov', size: contents.byteLength },
        user.id,
      );
      await sut.receiveChunk(activity, video.id, 0, contents, user.id);
      return video.id;
    };
    const remove = (videoId: string) => images.delete(activityId, videoId, user.id);
    // Runs the jobs that can run, and the ones put off as if their time had come, until none is left.
    const settle = async () => {
      for (let round = 0; round < 10; round++) {
        await sql`UPDATE background_job SET start_after = now() WHERE state IN ('created', 'retry')`.execute(db);
        if ((await runner.drain(QueueName.VideoProcessing, QueueName.Storage)) === 0) {
          return;
        }
      }
      throw new Error('The jobs never ended');
    };
    const stored = async () => {
      const { objects } = await storage.list('');
      return objects.map(({ path }) => path).toSorted();
    };
    const status = async (videoId: string) => {
      const video = await media.getById(videoId);
      return video?.status;
    };
    return {
      during,
      jobs,
      media,
      remove,
      service: promiseService(service),
      settle,
      status,
      storage,
      stored,
      transactions,
      upload,
      videos,
    };
  };

  describe.each(Object.keys(storages))('with files on %s', (kind) => {
    it.each([
      ['while its parts are joined', 'write', /original/],
      ['when its parts are joined but not recorded', 'written', /original/],
      ['while the converted video is stored', 'write', /video\.mp4/],
      ['when only the last converted file is left to record', 'written', /thumbnail/],
    ] as const)('leaves nothing of a video deleted %s, and all of its neighbours', async (_name, moment, pattern) => {
      const { during, remove, settle, status, stored, upload } = await setup(kind);
      const neighbour = await upload(Buffer.from('another clip'));
      await settle();
      const video = await upload();
      during[moment] = once(pattern, () => remove(video));

      await settle();

      await expect(status(video)).resolves.toBeUndefined();
      await expect(status(neighbour)).resolves.toBe('ready');
      await expect(stored()).resolves.toEqual(filesOf(neighbour));
    });

    it('leaves nothing of a video deleted on the last try of its job', async () => {
      const { during, remove, settle, stored, upload } = await setup(kind);
      const video = await upload();
      let tries = 0;
      during.write = () => (++tries < 4 ? Promise.reject(new Error('The disk is full')) : Promise.resolve());
      during.written = once(/original/, () => remove(video));

      await settle();

      expect(tries).toBe(4);
      await expect(stored()).resolves.toEqual([]);
    });

    it('keeps the files of a video whose job fails for good', async () => {
      const { settle, status, stored, upload, videos } = await setup(kind);
      const video = await upload();
      videos.submit = () => Promise.reject(new Error('The video processor is down'));

      await settle();

      await expect(status(video)).resolves.toBe('failed');
      await expect(stored()).resolves.toEqual([filesOf(video)[0]]);
    });

    it('keeps the only copy of a video when the answer to its saving is lost', async () => {
      const { settle, status, stored, transactions, upload, storage } = await setup(kind);
      const video = await upload();
      const withTransaction = transactions.withTransaction.bind(transactions);
      let lost = 0;
      transactions.withTransaction = async <T>(fn: (trx: KondisTransaction) => Promise<T>) => {
        const result = await withTransaction(fn);
        if (lost === 0) {
          lost += 1;
          throw new Error('Connection terminated unexpectedly');
        }
        return result;
      };

      await settle();

      expect(lost).toBe(1);
      await expect(status(video)).resolves.toBe('ready');
      await expect(stored()).resolves.toEqual(filesOf(video));
      await expect(storage.read(filesOf(video)[0])).resolves.toEqual(CLIP);
    });

    it('deletes nothing while the database cannot say whether the video is gone', async () => {
      const { during, media, remove, settle, stored, upload } = await setup(kind);
      const video = await upload();
      during.written = once(/original/, () => remove(video));
      media.exists = () => Promise.reject(new Error('Connection terminated unexpectedly'));

      await settle();

      await expect(stored()).resolves.toEqual([filesOf(video)[0]]);
    });

    it('keeps the files of a video whose job waits in a paused queue', async () => {
      const { jobs, settle, status, stored, upload } = await setup(kind);
      const video = await upload();
      await jobs.pause(QueueName.VideoProcessing);

      await settle();
      await expect(status(video)).resolves.toBe('pending');
      await expect(stored()).resolves.toEqual([`videos/${video}/000000.part`]);

      await jobs.resume(QueueName.VideoProcessing);
      await settle();
      await expect(status(video)).resolves.toBe('ready');
      await expect(stored()).resolves.toEqual(filesOf(video));
    });

    it('keeps the video an activity has when the same file is added again and dropped or deleted', async () => {
      const { during, remove, settle, status, stored, upload } = await setup(kind);
      const first = await upload();
      await settle();

      const dropped = await upload();
      await settle();
      const deleted = await upload();
      during.write = once(/original/, () => remove(deleted));
      await settle();

      await expect(status(dropped)).resolves.toBeUndefined();
      await expect(status(first)).resolves.toBe('ready');
      await expect(stored()).resolves.toEqual(filesOf(first));

      // Deleting the video and adding the file once more gives a new video with files of its own.
      await remove(first);
      const again = await upload();
      await settle();
      await expect(status(again)).resolves.toBe('ready');
      await expect(stored()).resolves.toEqual(filesOf(again));
    });

    it('takes the same file again after its conversion failed, and leaves nothing of the failed one', async () => {
      const { media, settle, status, stored, upload, videos } = await setup(kind);
      const { submit } = videos;
      videos.submit = () => Promise.reject(new UnsupportedVideoError('The file has no video in it'));
      const failed = await upload();
      await settle();
      await expect(status(failed)).resolves.toBe('failed');

      videos.submit = submit;
      const again = await upload();
      await settle();

      await expect(status(failed)).resolves.toBeUndefined();
      await expect(status(again)).resolves.toBe('ready');
      await expect(media.getById(again)).resolves.toMatchObject({ checksum: expect.not.stringContaining('upload:') });
      await expect(stored()).resolves.toEqual(filesOf(again));
    });

    it('keeps the files of every other video when a job names no video or an odd one', async () => {
      const { media, service, settle, stored, upload } = await setup(kind);
      const video = await upload();
      await settle();
      const ids = ['', '.', '..', '/', '*', video.slice(0, 8), video.toUpperCase(), `{${video}}`, `${video}/..`];
      // Even if the database took such an id for that of a deleted video.
      media.getById = () => Promise.resolve(undefined);
      media.exists = () => Promise.resolve(false);

      for (const videoId of [...ids, crypto.randomUUID(), undefined as never, null as never]) {
        await service.handleIngest({ videoId }).catch(() => {});
        await service.handleCollect({ videoId, polls: 0 }).catch(() => {});
      }

      await expect(stored()).resolves.toEqual(filesOf(video));
    });

    it('keeps the files of a video whose row is being restored', async () => {
      const { service, settle, status, stored, upload } = await setup(kind);
      const video = await upload();
      await settle();
      const restored = Promise.withResolvers<void>();
      const emptied = Promise.withResolvers<void>();
      const restore = db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('activity_image')
          .selectAll()
          .where('id', '=', video)
          .executeTakeFirstOrThrow();
        const files = await trx.selectFrom('activity_image_file').selectAll().where('image_id', '=', video).execute();
        await sql`TRUNCATE activity_image CASCADE`.execute(trx);
        emptied.resolve();
        await restored.promise;
        await trx.insertInto('activity_image').values(row).execute();
        await trx.insertInto('activity_image_file').values(files).execute();
      });
      await emptied.promise;

      const job = service.handleIngest({ videoId: video });
      await new Promise((resolve) => setTimeout(resolve, 100));
      restored.resolve();
      await Promise.all([restore, job]);

      await expect(status(video)).resolves.toBe('processing');
      await expect(stored()).resolves.toEqual(filesOf(video));
    });
  });
});
