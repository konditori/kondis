import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ImageProcessor, IngestedImage } from 'src/contracts/image-processor';
import type { JobRepository } from 'src/contracts/job.repository';
import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import { JobStatus } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { ActivityImageService } from 'src/services/activity-image.service';
import type { KondisDatabase } from 'src/types';
import type { JobItem } from 'src/types/jobs';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps, newTestService } from 'test/utils';

const UNREADABLE = 'This photo could not be read';
const metadata = { format: 'heif', width: 40, height: 30 };
const variant = { data: Buffer.from('variant'), info: { width: 40, height: 30 } };

describe(ActivityImageService.name, () => {
  let db: KondisDatabase;
  let storageDir: string;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-image-service-'));
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
    await rm(storageDir, { recursive: true, force: true });
  });

  // A photo whose first try kept the original and failed, as a HEIC photo did on a server that could not read them.
  const setup = async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const activityId = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'with a photo');
    const media = new MediaRepository(db);
    const hashes = new NodeCryptoRepository();
    const storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, hashes);
    const queued: JobItem[] = [];
    const images = {
      ingest: vi.fn<() => Promise<IngestedImage>>(() => Promise.resolve({ metadata, error: UNREADABLE })),
      transform: vi.fn(() => Promise.resolve(variant)),
    };
    const { sut } = newTestService(
      ActivityImageService,
      [
        newServiceDeps({
          activityRepository: new ActivityRepository(db),
          cryptoRepository: hashes,
          databaseRepository: new DatabaseRepository(db),
          eventRepository: { emit: () => Promise.resolve() } as unknown as RealtimeRepository,
          jobRepository: {
            queueAll: (items: JobItem[]) => Promise.resolve(void queued.push(...items)),
          } as unknown as JobRepository,
          mediaRepository: media,
          storageRepository: storage,
        }),
        images as unknown as ImageProcessor,
      ],
      {},
    );

    const buffer = Buffer.from('a heic photo');
    const storagePath = storage.buildTemporaryPath('.heic');
    await storage.write(storagePath, buffer);
    const checksum = await hashes.sha256(buffer);
    const { id } = await media.create({
      activity_id: activityId,
      checksum,
      original_name: 'finish.heic',
      caption: null,
      sort_order: 0,
      status: 'pending',
      processing_version: 1,
    });
    const ingest = () =>
      sut.handleIngest({
        imageId: id,
        uploadId: crypto.randomUUID(),
        storagePath,
        originalName: 'finish.heic',
        checksum,
      });
    await expect(ingest()).rejects.toThrow(UNREADABLE);
    const photo = async () => {
      const [image, files] = await Promise.all([media.getById(id), media.getFiles(id)]);
      return { status: image?.status, error: image?.error, variants: files.map((file) => file.variant).toSorted() };
    };
    await expect(photo()).resolves.toEqual({ status: 'failed', error: UNREADABLE, variants: ['original'] });
    return { id, images, ingest, media, photo, queued, storage, sut };
  };

  const finished = { status: 'ready', error: null, variants: ['original', 'preview', 'thumbnail'] };

  it('makes a failed photo from its stored original, and then leaves it alone', async () => {
    const { id, photo, queued, sut } = await setup();

    await sut.handleQueueAll();
    expect(queued).toEqual([{ name: 'ActivityImageGenerateThumbnails', data: { id } }]);
    await expect(sut.handleGenerateThumbnails({ id })).resolves.toBe(JobStatus.Success);
    await expect(photo()).resolves.toEqual(finished);

    queued.length = 0;
    await sut.handleQueueAll();
    expect(queued).toEqual([]);
  });

  it('keeps a photo ready that is finished while its upload is tried again', async () => {
    const { id, images, ingest, photo, sut } = await setup();
    // The next try of the upload has started and fails, but only after the photo was made from its original.
    images.ingest.mockImplementationOnce(async () => {
      await sut.handleGenerateThumbnails({ id });
      return { metadata, error: UNREADABLE };
    });

    await expect(ingest()).rejects.toThrow(UNREADABLE);
    await expect(photo()).resolves.toEqual(finished);

    images.ingest.mockRejectedValueOnce(new Error('unreachable'));
    await expect(ingest()).resolves.toBe(JobStatus.Skipped);
    await expect(photo()).resolves.toEqual(finished);
  });

  it('skips a photo that its upload finished first', async () => {
    const { id, images, ingest, photo, sut } = await setup();
    images.ingest.mockResolvedValueOnce({ metadata, variants: { preview: variant, thumbnail: variant } });
    await expect(ingest()).resolves.toBe(JobStatus.Success);

    await expect(sut.handleGenerateThumbnails({ id })).resolves.toBe(JobStatus.Skipped);

    expect(images.transform).not.toHaveBeenCalled();
    await expect(photo()).resolves.toEqual(finished);
  });

  it('keeps the state and the error of a photo that cannot be made again', async () => {
    const { id, images, media, photo, storage, sut } = await setup();
    const before = await photo();
    images.transform.mockRejectedValue(new Error('HTTP 422 for preview'));
    await expect(sut.handleGenerateThumbnails({ id })).rejects.toThrow('HTTP 422');
    await expect(photo()).resolves.toEqual(before);

    await media.update(id, { status: 'ready', error: null });
    await expect(sut.handleGenerateThumbnails({ id })).rejects.toThrow('HTTP 422');
    await expect(photo()).resolves.toEqual({ ...before, status: 'ready', error: null });

    await media.update(id, { status: 'failed', error: UNREADABLE });
    const [original] = await media.getFiles(id);
    await storage.delete(original.storage_path);
    await expect(sut.handleGenerateThumbnails({ id })).rejects.toThrow();
    await expect(photo()).resolves.toEqual(before);
  });

  it('gives every photo the place it was sent, in whatever order the moves arrive', async () => {
    const factory = createMediumFactory(db);
    const { id: userId } = await factory.newUser();
    const activityId = await factory.newActivity(userId, new Date('2024-01-01T08:00:00.000Z'), 'with ten photos');
    const media = new MediaRepository(db);
    const { sut } = newTestService(
      ActivityImageService,
      [
        newServiceDeps({
          activityRepository: new ActivityRepository(db),
          databaseRepository: new DatabaseRepository(db),
          mediaRepository: media,
        }),
        {} as ImageProcessor,
      ],
      {},
    );
    let order: string[] = [];
    for (let place = 0; place < 10; place++) {
      const { id } = await media.create({
        activity_id: activityId,
        checksum: String(place).padStart(64, '0'),
        original_name: `${place}.jpg`,
        caption: null,
        sort_order: place,
        status: 'ready',
        processing_version: 1,
      });
      order.push(id);
    }

    for (let round = 0; round < 10; round++) {
      // The last photo becomes the first, which moves all the others too.
      order = [order.at(-1)!, ...order.slice(0, -1)];
      const moves = order.map((id, sortOrder) => ({ id, sortOrder }));
      const arrivals = [...moves.slice(round), ...moves.slice(0, round)].toReversed();
      await Promise.all(arrivals.map(({ id, sortOrder }) => sut.update(activityId, id, { sortOrder }, userId)));

      const photos = await media.listForActivity(activityId);
      expect(photos.map(({ id, sort_order }) => ({ id, sortOrder: sort_order }))).toEqual(moves);
    }
  });
});
