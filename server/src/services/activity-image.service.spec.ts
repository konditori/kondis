import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CryptoRepository } from 'src/contracts/crypto.repository';
import type { ImageProcessor } from 'src/contracts/image-processor';
import type { JobRepository } from 'src/contracts/job.repository';
import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { JobName, JobStatus } from 'src/enum';
import type { ActivityRepository } from 'src/repositories/activity.repository';
import type { MediaRepository } from 'src/repositories/media.repository';
import { ActivityImageService } from 'src/services/activity-image.service';
import type { KondisTransaction } from 'src/types';
import { newServiceDeps, newTestService } from 'test/utils';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const ACTIVITY_ID = '00000000-0000-4000-8000-000000000002';
const IMAGE_ID = '00000000-0000-4000-8000-000000000003';
const CHECKSUM = 'a'.repeat(64);
const transaction = {} as KondisTransaction;

// A strength workout: no upload behind it and no route.
const activity = {
  id: ACTIVITY_ID,
  user_id: USER_ID,
  upload_id: null,
  sport: 'weight_training',
  name: 'Push day',
  description: null,
  started_at: new Date('2026-12-16T18:00:00.000Z'),
  timezone_offset_minutes: null,
  tags: [],
  metrics_computed_at: null,
  best_efforts_computed_at: null,
  exclude_from_rankings: false,
  map_type: null,
  location: null,
  route_matches_computed_at: null,
  metrics: null,
  created_at: new Date('2026-12-16T18:00:00.000Z'),
  updated_at: new Date('2026-12-16T18:00:00.000Z'),
};

const anImage = (overrides: Record<string, unknown> = {}) => ({
  id: IMAGE_ID,
  activity_id: ACTIVITY_ID,
  checksum: CHECKSUM,
  original_name: 'finish.jpg',
  caption: null,
  sort_order: 0,
  status: 'pending',
  error: null,
  width: null,
  height: null,
  mime_type: null,
  byte_size: null,
  processing_version: 1,
  created_at: new Date('2026-12-16T18:00:00.000Z'),
  updated_at: new Date('2026-12-16T18:00:00.000Z'),
  ...overrides,
});

const setup = () => {
  const mocks = {
    activityRepository: { getById: vi.fn(() => Promise.resolve(activity)) },
    cryptoRepository: { sha256: vi.fn(() => Promise.resolve(CHECKSUM)) },
    eventRepository: { emit: vi.fn(() => Promise.resolve()) },
    jobRepository: { queue: vi.fn(() => Promise.resolve()) },
    mediaRepository: {
      getByActivityChecksum: vi.fn<() => Promise<unknown>>(() => Promise.resolve(undefined)),
      getById: vi.fn(() => Promise.resolve(anImage())),
      getFiles: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
      create: vi.fn(() => Promise.resolve(anImage())),
      nextSortOrder: vi.fn(() => Promise.resolve(0)),
      update: vi.fn((_id: string, input: Record<string, unknown>) => Promise.resolve(anImage(input))),
      upsertFile: vi.fn(() => Promise.resolve()),
    },
    storageRepository: {
      buildTemporaryPath: vi.fn(() => 'temporary/upload.jpg'),
      buildImagePath: vi.fn((id: string, variant: string, extension: string) => `images/${id}/${variant}${extension}`),
      read: vi.fn(() => Promise.resolve(Buffer.from('original'))),
      write: vi.fn(() => Promise.resolve()),
    },
    databaseRepository: {
      withTransaction: vi.fn(async (fn: (trx: KondisTransaction) => Promise<unknown>) => fn(transaction)),
    },
    images: {
      metadata: vi.fn(),
      transform: vi.fn(() => Promise.resolve({ data: Buffer.from('variant'), info: { width: 10, height: 10 } })),
    },
  };
  return newTestService(
    ActivityImageService,
    [
      newServiceDeps({
        activityRepository: mocks.activityRepository as unknown as ActivityRepository,
        cryptoRepository: mocks.cryptoRepository as unknown as CryptoRepository,
        eventRepository: mocks.eventRepository as unknown as RealtimeRepository,
        jobRepository: mocks.jobRepository as unknown as JobRepository,
        mediaRepository: mocks.mediaRepository as unknown as MediaRepository,
        storageRepository: mocks.storageRepository as unknown as StorageRepository,
        databaseRepository: mocks.databaseRepository as unknown as TransactionRepository,
      }),
      mocks.images as unknown as ImageProcessor,
    ],
    mocks,
  );
};

const upload = { originalname: 'finish.jpg', buffer: Buffer.from('photo') } as never;

describe(ActivityImageService.name, () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('upload', () => {
    it('queues a photo for an activity without an upload, such as a strength workout', async () => {
      const { sut, mocks } = setup();

      await expect(sut.upload(ACTIVITY_ID, upload, undefined, USER_ID)).resolves.toMatchObject({ id: IMAGE_ID });

      expect(mocks.jobRepository.queue).toHaveBeenCalledWith(
        expect.objectContaining({
          name: JobName.ActivityImageIngest,
          data: expect.objectContaining({ imageId: IMAGE_ID, storagePath: 'temporary/upload.jpg' }),
        }),
        { transaction },
      );
    });

    it('returns a photo already on the activity without processing it again', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getByActivityChecksum.mockResolvedValue(anImage({ status: 'ready' }));

      await sut.upload(ACTIVITY_ID, upload, undefined, USER_ID);

      expect(mocks.storageRepository.write).not.toHaveBeenCalled();
      expect(mocks.jobRepository.queue).not.toHaveBeenCalled();
    });

    it('processes a photo that failed before again when it is uploaded again', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getByActivityChecksum.mockResolvedValue(anImage({ status: 'failed', error: 'DNS' }));

      await sut.upload(ACTIVITY_ID, upload, undefined, USER_ID);

      expect(mocks.storageRepository.write).toHaveBeenCalledWith('temporary/upload.jpg', expect.any(Buffer));
      expect(mocks.mediaRepository.create).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        IMAGE_ID,
        { status: 'pending', error: null },
        transaction,
      );
      expect(mocks.jobRepository.queue).toHaveBeenCalledWith(
        expect.objectContaining({ name: JobName.ActivityImageIngest }),
        { transaction },
      );
    });
  });

  describe('handleGenerateThumbnails', () => {
    it('tells open activity screens once the photo is ready', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getFiles.mockResolvedValue([
        { variant: 'original', storage_path: `images/${IMAGE_ID}/original.jpg` },
      ]);

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        IMAGE_ID,
        { status: 'ready', error: null },
        transaction,
      );
      expect(mocks.eventRepository.emit).toHaveBeenCalledWith(
        'ActivityUpdate',
        expect.objectContaining({ id: ACTIVITY_ID }),
      );
    });

    it('keeps the photo ready when the event cannot be sent', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getFiles.mockResolvedValue([
        { variant: 'original', storage_path: `images/${IMAGE_ID}/original.jpg` },
      ]);
      mocks.eventRepository.emit.mockRejectedValue(new Error('realtime is down'));

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.update).not.toHaveBeenCalledWith(
        IMAGE_ID,
        expect.objectContaining({ status: 'failed' }),
      );
    });
  });
});
