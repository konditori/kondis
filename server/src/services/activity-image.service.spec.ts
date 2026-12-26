import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CryptoRepository } from 'src/contracts/crypto.repository';
import type { ImageProcessor, IngestedImage } from 'src/contracts/image-processor';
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
const UPLOAD_ID = '00000000-0000-4000-8000-000000000004';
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
    activityRepository: {
      getById: vi.fn(() => Promise.resolve(activity)),
      getByUploadId: vi.fn(() => Promise.resolve(activity)),
    },
    cryptoRepository: { sha256: vi.fn(() => Promise.resolve(CHECKSUM)) },
    eventRepository: { emit: vi.fn(() => Promise.resolve()) },
    jobRepository: { queue: vi.fn(() => Promise.resolve()), queueAll: vi.fn(() => Promise.resolve()) },
    mediaRepository: {
      getByActivityChecksum: vi.fn<() => Promise<unknown>>(() => Promise.resolve(undefined)),
      getById: vi.fn(() => Promise.resolve(anImage())),
      getFiles: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
      create: vi.fn(() => Promise.resolve(anImage())),
      nextSortOrder: vi.fn(() => Promise.resolve(0)),
      update: vi.fn((_id: string, input: Record<string, unknown>) => Promise.resolve(anImage(input))),
      updateUnlessReady: vi.fn(() => Promise.resolve()),
      getIdsWithoutThumbnail: vi.fn<() => Promise<string[]>>(() => Promise.resolve([])),
      getIdsWithoutMedium: vi.fn<() => Promise<string[]>>(() => Promise.resolve([])),
      delete: vi.fn(() => Promise.resolve()),
      upsertFile: vi.fn(() => Promise.resolve()),
      upsertFiles: vi.fn(() => Promise.resolve()),
    },
    storageRepository: {
      buildTemporaryPath: vi.fn(() => 'temporary/upload.jpg'),
      buildImagePath: vi.fn((id: string, variant: string, extension: string) => `images/${id}/${variant}${extension}`),
      read: vi.fn(() => Promise.resolve(Buffer.from('original'))),
      write: vi.fn(() => Promise.resolve()),
      delete: vi.fn(() => Promise.resolve()),
    },
    databaseRepository: {
      withTransaction: vi.fn(async (fn: (trx: KondisTransaction) => Promise<unknown>) => fn(transaction)),
    },
    images: {
      metadata: vi.fn(),
      transform: vi.fn(() => Promise.resolve({ data: Buffer.from('variant'), info: { width: 10, height: 10 } })),
      ingest: vi.fn<() => Promise<IngestedImage>>(() =>
        Promise.resolve({
          metadata: { format: 'jpeg', width: 4000, height: 3000 },
          variants: {
            preview: { data: Buffer.from('the preview'), info: { width: 1440, height: 1080 } },
            thumbnail: { data: Buffer.from('thumb'), info: { width: 250, height: 188 } },
          },
        }),
      ),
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

const stored = (...variants: string[]) =>
  variants.map((variant) => ({ variant, storage_path: `images/${IMAGE_ID}/${variant}` }));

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

  describe('handleAttach', () => {
    it('marks the photos of an import, which a photo added by hand is not', async () => {
      const { sut, mocks } = setup();
      const images = [{ originalName: 'finish.jpg', storagePath: 'temporary/a.jpg', checksum: CHECKSUM, sortOrder: 0 }];

      await expect(sut.handleAttach({ uploadId: UPLOAD_ID, images })).resolves.toBe(JobStatus.Success);
      await sut.upload(ACTIVITY_ID, upload, undefined, USER_ID);

      const data = {
        imageId: IMAGE_ID,
        uploadId: null,
        storagePath: 'temporary/a.jpg',
        originalName: 'finish.jpg',
        checksum: CHECKSUM,
      };
      expect(mocks.jobRepository.queue.mock.calls).toStrictEqual([
        [{ name: JobName.ActivityImageIngest, data: { ...data, imported: true } }, { transaction }],
        [
          { name: JobName.ActivityImageIngest, data: { ...data, storagePath: 'temporary/upload.jpg' } },
          { transaction },
        ],
      ]);
    });
  });

  describe('handleIngest', () => {
    const job = {
      imageId: IMAGE_ID,
      uploadId: UPLOAD_ID,
      storagePath: 'temporary/upload.jpg',
      originalName: 'finish.jpg',
      checksum: CHECKSUM,
    };

    it('finishes a photo in one job: one reading of it, its four files and no job for the thumbnails', async () => {
      const { sut, mocks } = setup();

      await expect(sut.handleIngest(job)).resolves.toBe(JobStatus.Success);

      expect(mocks.storageRepository.read).toHaveBeenCalledExactlyOnceWith('temporary/upload.jpg');
      expect(mocks.images.ingest).toHaveBeenCalledExactlyOnceWith(Buffer.from('original'));
      expect(mocks.images.metadata).not.toHaveBeenCalled();
      // The medium size comes from the preview, not from another reading of the photo.
      expect(mocks.images.transform).toHaveBeenCalledExactlyOnceWith(Buffer.from('the preview'), 'medium');
      expect(mocks.storageRepository.write.mock.calls).toEqual([
        [`images/${IMAGE_ID}/original.jpg`, Buffer.from('original')],
        [`images/${IMAGE_ID}/preview.jpg`, Buffer.from('the preview')],
        [`images/${IMAGE_ID}/thumbnail.webp`, Buffer.from('thumb')],
        [`images/${IMAGE_ID}/medium.webp`, Buffer.from('variant')],
      ]);
      expect(mocks.mediaRepository.upsertFiles).toHaveBeenCalledExactlyOnceWith(
        [
          {
            image_id: IMAGE_ID,
            variant: 'original',
            storage_path: `images/${IMAGE_ID}/original.jpg`,
            mime_type: 'image/jpeg',
            byte_size: 8,
            width: 4000,
            height: 3000,
          },
          {
            image_id: IMAGE_ID,
            variant: 'preview',
            storage_path: `images/${IMAGE_ID}/preview.jpg`,
            mime_type: 'image/jpeg',
            byte_size: 11,
            width: 1440,
            height: 1080,
          },
          {
            image_id: IMAGE_ID,
            variant: 'thumbnail',
            storage_path: `images/${IMAGE_ID}/thumbnail.webp`,
            mime_type: 'image/webp',
            byte_size: 5,
            width: 250,
            height: 188,
          },
        ],
        transaction,
      );
      expect(mocks.mediaRepository.update).toHaveBeenCalledExactlyOnceWith(
        IMAGE_ID,
        {
          mime_type: 'image/jpeg',
          byte_size: 8,
          width: 4000,
          height: 3000,
          status: 'ready',
          error: null,
          processing_version: 2,
        },
        transaction,
      );
      expect(mocks.jobRepository.queue).not.toHaveBeenCalled();
      expect(mocks.eventRepository.emit).toHaveBeenCalledWith(
        'ActivityUpdate',
        expect.objectContaining({ id: ACTIVITY_ID }),
      );
    });

    it.each([
      ['an image processor that does not know it', 'transform' as const],
      ['storage that is full', 'write' as const],
    ])('finishes a photo without its medium size on %s', async (_, fails) => {
      const { sut, mocks } = setup();
      if (fails === 'transform') {
        mocks.images.transform.mockRejectedValue(new Error('Image processor returned HTTP 404 for medium'));
      } else {
        mocks.storageRepository.write.mockImplementation(((path: string) =>
          path.includes('medium') ? Promise.reject(new Error('ENOSPC')) : Promise.resolve()) as never);
      }

      await expect(sut.handleIngest(job)).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.upsertFiles).toHaveBeenCalledExactlyOnceWith(
        ['original', 'preview', 'thumbnail'].map((variant) => expect.objectContaining({ variant }) as unknown),
        transaction,
      );
      expect(mocks.mediaRepository.update).toHaveBeenCalledExactlyOnceWith(
        IMAGE_ID,
        expect.objectContaining({ status: 'ready', processing_version: 1 }),
        transaction,
      );
      expect(mocks.mediaRepository.updateUnlessReady).not.toHaveBeenCalled();
    });

    it('keeps the format of the original in its name', async () => {
      const { sut, mocks } = setup();
      mocks.images.ingest.mockResolvedValue({
        metadata: { format: 'heif', width: 10, height: 10 },
        variants: {
          preview: { data: Buffer.from('p'), info: { width: 10, height: 10 } },
          thumbnail: { data: Buffer.from('t'), info: { width: 10, height: 10 } },
        },
      });

      await sut.handleIngest(job);

      expect(mocks.storageRepository.write).toHaveBeenCalledWith(
        `images/${IMAGE_ID}/original.heif`,
        expect.any(Buffer),
      );
      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        IMAGE_ID,
        expect.objectContaining({ mime_type: 'image/heif', status: 'ready' }),
        transaction,
      );
    });

    it('skips a photo that was deleted', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(undefined as never);

      await expect(sut.handleIngest(job)).resolves.toBe(JobStatus.Skipped);

      expect(mocks.storageRepository.read).not.toHaveBeenCalled();
    });

    it('skips a photo that was made from its stored original between two tries', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage({ status: 'ready' }));

      await expect(sut.handleIngest(job)).resolves.toBe(JobStatus.Skipped);

      expect(mocks.images.ingest).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.update).not.toHaveBeenCalled();
    });

    it('fails a photo whose bytes are not the ones that were uploaded', async () => {
      const { sut, mocks } = setup();
      mocks.cryptoRepository.sha256.mockResolvedValue('b'.repeat(64));

      await expect(sut.handleIngest(job)).rejects.toThrow('Image upload checksum mismatch');

      expect(mocks.images.ingest).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.updateUnlessReady).toHaveBeenCalledExactlyOnceWith(IMAGE_ID, {
        status: 'failed',
        error: 'Image upload checksum mismatch',
      });
    });

    it('fails an image of a kind that is not kept, and stores nothing of it', async () => {
      const { sut, mocks } = setup();
      mocks.images.ingest.mockResolvedValue({ metadata: { format: 'gif', width: 10, height: 10 } });

      await expect(sut.handleIngest(job)).rejects.toThrow('Unsupported or invalid image');

      expect(mocks.storageRepository.write).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.upsertFiles).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.updateUnlessReady).toHaveBeenCalledExactlyOnceWith(IMAGE_ID, {
        status: 'failed',
        error: 'Unsupported or invalid image',
      });
    });

    it('keeps the original of a photo that could not be resized, so its thumbnails can be made later', async () => {
      const { sut, mocks } = setup();
      mocks.images.ingest.mockResolvedValue({
        metadata: { format: 'jpeg', width: 4000, height: 3000 },
        error: 'premature end of JPEG image',
      });

      await expect(sut.handleIngest(job)).rejects.toThrow('premature end of JPEG image');

      expect(mocks.storageRepository.write.mock.calls).toEqual([
        [`images/${IMAGE_ID}/original.jpg`, Buffer.from('original')],
      ]);
      expect(mocks.mediaRepository.upsertFiles).toHaveBeenCalledExactlyOnceWith(
        [expect.objectContaining({ variant: 'original', storage_path: `images/${IMAGE_ID}/original.jpg` })],
        transaction,
      );
      expect(mocks.mediaRepository.updateUnlessReady.mock.calls).toEqual([
        [IMAGE_ID, expect.objectContaining({ status: 'pending', width: 4000, height: 3000 }), transaction],
        [IMAGE_ID, { status: 'failed', error: 'premature end of JPEG image' }],
      ]);
      expect(mocks.eventRepository.emit).not.toHaveBeenCalled();
    });

    it('fails a photo the processor cannot read', async () => {
      const { sut, mocks } = setup();
      mocks.images.ingest.mockRejectedValue(new Error('Image processor returned HTTP 422 for ingest'));

      await expect(sut.handleIngest(job)).rejects.toThrow('HTTP 422');

      expect(mocks.mediaRepository.updateUnlessReady).toHaveBeenCalledExactlyOnceWith(IMAGE_ID, {
        status: 'failed',
        error: 'Image processor returned HTTP 422 for ingest',
      });
    });

    it('keeps the photo ready when the event cannot be sent', async () => {
      const { sut, mocks } = setup();
      mocks.eventRepository.emit.mockRejectedValue(new Error('realtime is down'));

      await expect(sut.handleIngest(job)).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.updateUnlessReady).not.toHaveBeenCalled();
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
        { status: 'ready', error: null, processing_version: 2 },
        transaction,
      );
      expect(mocks.storageRepository.write).toHaveBeenLastCalledWith(
        `images/${IMAGE_ID}/medium.webp`,
        Buffer.from('variant'),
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

      expect(mocks.mediaRepository.updateUnlessReady).not.toHaveBeenCalled();
    });

    it('gives a ready photo the medium size it lacks, from its preview, and changes nothing else', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage({ status: 'ready' }));
      mocks.mediaRepository.getFiles.mockResolvedValue(stored('original', 'preview', 'thumbnail'));

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).resolves.toBe(JobStatus.Success);

      expect(mocks.storageRepository.read).toHaveBeenCalledExactlyOnceWith(`images/${IMAGE_ID}/preview`);
      expect(mocks.images.transform).toHaveBeenCalledExactlyOnceWith(Buffer.from('original'), 'medium');
      expect(mocks.storageRepository.write).toHaveBeenCalledExactlyOnceWith(
        `images/${IMAGE_ID}/medium.webp`,
        Buffer.from('variant'),
      );
      expect(mocks.mediaRepository.update).toHaveBeenCalledExactlyOnceWith(IMAGE_ID, { processing_version: 2 });
      expect(mocks.mediaRepository.upsertFile).not.toHaveBeenCalled();
      expect(mocks.storageRepository.delete).not.toHaveBeenCalled();
    });

    it('leaves a ready photo as it was when its medium size cannot be made', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage({ status: 'ready' }));
      mocks.mediaRepository.getFiles.mockResolvedValue(stored('original', 'preview', 'thumbnail'));
      mocks.images.transform.mockRejectedValue(new Error('Image processor returned HTTP 404 for medium'));

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).rejects.toThrow('HTTP 404');

      expect(mocks.storageRepository.write).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.update).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.updateUnlessReady).not.toHaveBeenCalled();
    });

    it('leaves no medium size of a photo that was deleted while it was made', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage({ status: 'ready' }));
      mocks.mediaRepository.getFiles.mockResolvedValue(stored('original', 'preview', 'thumbnail'));
      mocks.mediaRepository.update.mockResolvedValue(undefined as never);

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.storageRepository.delete).toHaveBeenCalledExactlyOnceWith(`images/${IMAGE_ID}/medium.webp`);
    });

    it.each([
      ['has every size', ['original', 'preview', 'thumbnail'], { status: 'ready', processing_version: 2 }],
      ['has a thumbnail and no preview', ['original', 'thumbnail'], { status: 'ready' }],
      ['is a video', ['original', 'preview', 'thumbnail', 'video'], { status: 'ready', kind: 'video' }],
      ['has no stored original', [], {}],
    ])('skips a photo that %s', async (_, variants, state) => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage(state));
      mocks.mediaRepository.getFiles.mockResolvedValue(
        variants.map((variant) => ({ variant, storage_path: `images/${IMAGE_ID}/${variant}` })),
      );

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.storageRepository.read).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.update).not.toHaveBeenCalled();
    });

    it.each([
      ['photo that still cannot be read', { status: 'failed', error: 'HEIC photos are not supported' }],
      ['ready photo without a thumbnail', { status: 'ready' }],
    ])('leaves a %s as it was when it fails', async (_, state) => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage(state));
      mocks.mediaRepository.getFiles.mockResolvedValue([
        { variant: 'original', storage_path: `images/${IMAGE_ID}/original.heif` },
      ]);
      mocks.images.transform.mockRejectedValue(new Error('Image processor returned HTTP 422 for preview'));

      await expect(sut.handleGenerateThumbnails({ id: IMAGE_ID })).rejects.toThrow('HTTP 422');

      expect(mocks.mediaRepository.update).not.toHaveBeenCalled();
      expect(mocks.mediaRepository.updateUnlessReady).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it.each([
      [1, ['original', 'preview', 'thumbnail']],
      [2, ['original', 'preview', 'thumbnail', 'medium.webp']],
    ])('deletes every stored file of a photo of version %i', async (processing_version, names) => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(anImage({ status: 'ready', processing_version }));
      mocks.mediaRepository.getFiles.mockResolvedValue(stored('original', 'preview', 'thumbnail'));

      await expect(sut.delete(ACTIVITY_ID, IMAGE_ID, USER_ID)).resolves.toBe(true);

      expect(mocks.jobRepository.queue).toHaveBeenCalledExactlyOnceWith(
        { name: JobName.FileDelete, data: { paths: names.map((name) => `images/${IMAGE_ID}/${name}`) } },
        { transaction },
      );
    });
  });

  describe('handleQueueAll', () => {
    it('queues the photos without a medium size when it is asked for them, and only then', async () => {
      const { sut, mocks } = setup();
      const pages = [['a'], []];
      mocks.mediaRepository.getIdsWithoutMedium.mockImplementation(() => Promise.resolve(pages.shift()!));

      await sut.handleQueueAll({});
      expect(mocks.mediaRepository.getIdsWithoutMedium).not.toHaveBeenCalled();

      await expect(sut.handleQueueAll({ medium: true })).resolves.toBe(JobStatus.Success);
      expect(mocks.jobRepository.queueAll.mock.calls).toEqual([
        [[{ name: JobName.ActivityImageGenerateThumbnails, data: { id: 'a' } }]],
      ]);
    });

    it('queues the photos page by page', async () => {
      const { sut, mocks } = setup();
      const pages = [['a', 'b'], ['c'], []];
      mocks.mediaRepository.getIdsWithoutThumbnail.mockImplementation(() => Promise.resolve(pages.shift()!));

      await expect(sut.handleQueueAll()).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.getIdsWithoutThumbnail.mock.calls).toEqual([
        [{ after: undefined, limit: 1000 }],
        [{ after: 'b', limit: 1000 }],
        [{ after: 'c', limit: 1000 }],
      ]);
      const name = JobName.ActivityImageGenerateThumbnails;
      expect(mocks.jobRepository.queueAll.mock.calls).toEqual([
        [
          [
            { name, data: { id: 'a' } },
            { name, data: { id: 'b' } },
          ],
        ],
        [[{ name, data: { id: 'c' } }]],
      ]);
    });
  });
});
