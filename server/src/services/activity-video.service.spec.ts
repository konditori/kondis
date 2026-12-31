import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { CryptoRepository } from 'src/contracts/crypto.repository';
import type { JobRepository } from 'src/contracts/job.repository';
import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { UnsupportedVideoError, type VideoProcessor, type VideoTask } from 'src/contracts/video-processor';
import { JobName, JobStatus } from 'src/enum';
import type { ActivityRepository } from 'src/repositories/activity.repository';
import type { MediaRepository } from 'src/repositories/media.repository';
import { ActivityVideoService, COLLECT_POLL_LIMIT, collectDelaySeconds } from 'src/services/activity-video.service';
import type { KondisTransaction } from 'src/types';
import { videoChunkPath } from 'src/utils/activity-media';
import { newServiceDeps, newTestService } from 'test/utils';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const ACTIVITY_ID = '00000000-0000-4000-8000-000000000002';
const VIDEO_ID = '00000000-0000-4000-8000-000000000003';
const CHUNK = 4;
const transaction = {} as KondisTransaction;

const activity = {
  id: ACTIVITY_ID,
  user_id: USER_ID,
  upload_id: null,
  sport: 'run',
  name: 'Morning run',
  description: null,
  started_at: new Date('2026-12-16T07:00:00.000Z'),
  timezone_offset_minutes: null,
  tags: [],
  metrics_computed_at: null,
  best_efforts_computed_at: null,
  exclude_from_rankings: false,
  map_type: null,
  location: null,
  route_matches_computed_at: null,
  metrics: null,
  created_at: new Date('2026-12-16T07:00:00.000Z'),
  updated_at: new Date('2026-12-16T07:00:00.000Z'),
};

const aVideo = (overrides: Record<string, unknown> = {}) => ({
  id: VIDEO_ID,
  activity_id: ACTIVITY_ID,
  kind: 'video',
  checksum: 'upload:placeholder',
  original_name: 'finish.mov',
  caption: null,
  sort_order: 2,
  status: 'uploading',
  error: null,
  width: null,
  height: null,
  duration_ms: null,
  progress: null,
  mime_type: null,
  byte_size: null,
  upload_size: 10,
  upload_chunk_size: CHUNK,
  upload_received: 0,
  processing_version: 1,
  created_at: new Date('2026-12-16T18:00:00.000Z'),
  updated_at: new Date('2026-12-16T18:00:00.000Z'),
  ...overrides,
});

const streamOf = (text: string) => new Response(text).body!;

const setup = ({ processor = true, videoProcessing }: { processor?: boolean; videoProcessing?: boolean } = {}) => {
  const mocks = {
    activityRepository: { getById: vi.fn<() => Promise<unknown>>(() => Promise.resolve(activity)) },
    cryptoRepository: { uuid: vi.fn(() => 'a-uuid') },
    eventRepository: { emit: vi.fn(() => Promise.resolve()) },
    jobRepository: { queue: vi.fn(() => Promise.resolve()) },
    mediaRepository: {
      getById: vi.fn<() => Promise<unknown>>(() => Promise.resolve(aVideo())),
      exists: vi.fn(() => Promise.resolve(true)),
      getByActivityChecksum: vi.fn<() => Promise<unknown>>(() => Promise.resolve(undefined)),
      getFiles: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
      listUnfinishedVideos: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
      create: vi.fn((input: Record<string, unknown>) => Promise.resolve(aVideo(input))),
      nextSortOrder: vi.fn(() => Promise.resolve(2)),
      update: vi.fn((_id: string, input: Record<string, unknown>) => Promise.resolve(aVideo(input))),
      advanceUpload: vi.fn<(id: string, offset: number, length: number) => Promise<unknown>>((_id, offset, length) =>
        Promise.resolve(aVideo({ upload_received: offset + length })),
      ),
      upsertFile: vi.fn(() => Promise.resolve()),
      upsertFiles: vi.fn(() => Promise.resolve()),
      delete: vi.fn(() => Promise.resolve()),
    },
    storageRepository: {
      buildImagePath: vi.fn((id: string, variant: string, extension: string) => `images/${id}/${variant}${extension}`),
      write: vi.fn(() => Promise.resolve()),
      delete: vi.fn((_path: string) => Promise.resolve()),
      readStream: vi.fn((path: string) =>
        Promise.resolve({ stream: streamOf(path.endsWith('1.part') ? 'efgh' : 'abcd'), size: 4 }),
      ),
      writeStream: vi.fn(async (_path: string, stream: ReadableStream<Uint8Array>, _size: number) => {
        await new Response(stream).arrayBuffer();
      }),
    },
    databaseRepository: {
      withTransaction: vi.fn(async (fn: (trx: KondisTransaction) => Promise<unknown>) => fn(transaction)),
    },
    videos: {
      submit: vi.fn(() => Promise.resolve({ durationMs: 83_000, width: 1080, height: 1920 })),
      status: vi.fn<() => Promise<VideoTask | undefined>>(() => Promise.resolve({ state: 'running', progress: 0.4 })),
      output: vi.fn((_id: string, part: string) => Promise.resolve({ stream: streamOf(part), size: part.length })),
      remove: vi.fn(() => Promise.resolve()),
    },
  };
  return newTestService(
    ActivityVideoService,
    [
      newServiceDeps({
        activityRepository: mocks.activityRepository as unknown as ActivityRepository,
        cryptoRepository: mocks.cryptoRepository as unknown as CryptoRepository,
        eventRepository: mocks.eventRepository as unknown as RealtimeRepository,
        jobRepository: mocks.jobRepository as unknown as JobRepository,
        mediaRepository: mocks.mediaRepository as unknown as MediaRepository,
        storageRepository: mocks.storageRepository as unknown as StorageRepository,
        databaseRepository: mocks.databaseRepository as unknown as TransactionRepository,
        videoProcessing,
      }),
      processor ? (mocks.videos as unknown as VideoProcessor) : undefined,
    ],
    mocks,
  );
};

const queuedJobs = (queue: ReturnType<typeof vi.fn>) =>
  queue.mock.calls.map(([job]) => job as { name: JobName; data: Record<string, unknown> });

describe(ActivityVideoService.name, () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('createUpload', () => {
    it('starts an upload in chunks', async () => {
      const { sut, mocks } = setup();

      const result = await sut.createUpload(ACTIVITY_ID, { filename: 'finish.mov', size: 10 }, USER_ID);

      expect(result.upload).toEqual({ size: 10, received: 0, chunkSize: UPLOAD_LIMITS.videoChunkBytes });
      expect(result.video).toMatchObject({ id: VIDEO_ID, kind: 'video', status: 'uploading' });
      expect(mocks.mediaRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'video', status: 'uploading', upload_size: 10, sort_order: 2 }),
      );
    });

    it('is refused when the server does not convert videos', async () => {
      const { sut, mocks } = setup({ processor: false });

      await expect(sut.createUpload(ACTIVITY_ID, { filename: 'finish.mov', size: 10 }, USER_ID)).rejects.toThrow(
        'This server does not process videos',
      );
      expect(mocks.mediaRepository.create).not.toHaveBeenCalled();
    });

    it('is open on an API process that leaves converting to another process', async () => {
      const { sut } = setup({ processor: false, videoProcessing: true });

      await expect(sut.createUpload(ACTIVITY_ID, { filename: 'finish.mov', size: 10 }, USER_ID)).resolves.toBeDefined();
    });

    it('refuses a file that is not a video', async () => {
      const { sut } = setup();

      await expect(sut.createUpload(ACTIVITY_ID, { filename: 'notes.txt', size: 10 }, USER_ID)).rejects.toThrow(
        'A video file ends in',
      );
    });

    it('refuses a video over the size limit', async () => {
      const { sut } = setup();

      await expect(
        sut.createUpload(ACTIVITY_ID, { filename: 'long.mp4', size: UPLOAD_LIMITS.videoFileBytes + 1 }, USER_ID),
      ).rejects.toThrow('A video is at most');
    });

    it("refuses someone else's activity", async () => {
      const { sut, mocks } = setup();
      mocks.activityRepository.getById.mockResolvedValue(undefined);

      await expect(sut.createUpload(ACTIVITY_ID, { filename: 'finish.mov', size: 10 }, USER_ID)).rejects.toThrow(
        `Activity ${ACTIVITY_ID} does not exist`,
      );
    });
  });

  describe('listUnfinished', () => {
    it('gives the videos of an activity that are not ready, with their file names', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.listUnfinishedVideos.mockResolvedValue([
        aVideo({ status: 'processing', progress: 0.4, upload_received: 10 }),
        aVideo({ status: 'failed', error: 'No frame of the video could be read', original_name: 'start.mp4' }),
      ]);

      await expect(sut.listUnfinished(ACTIVITY_ID, USER_ID)).resolves.toMatchObject([
        { filename: 'finish.mov', video: { id: VIDEO_ID, status: 'processing', progress: 0.4, error: null } },
        { filename: 'start.mp4', video: { status: 'failed', error: 'No frame of the video could be read' } },
      ]);
      expect(mocks.activityRepository.getById).toHaveBeenCalledWith(ACTIVITY_ID, USER_ID);
    });

    it("refuses someone else's activity", async () => {
      const { sut, mocks } = setup();
      mocks.activityRepository.getById.mockResolvedValue(undefined);

      await expect(sut.listUnfinished(ACTIVITY_ID, USER_ID)).rejects.toMatchObject({ _tag: 'NotFoundError' });
      expect(mocks.mediaRepository.listUnfinishedVideos).not.toHaveBeenCalled();
    });
  });

  describe('receiveChunk', () => {
    it('stores a chunk and moves the upload on', async () => {
      const { sut, mocks } = setup();

      const result = await sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 0, new Uint8Array(CHUNK), USER_ID);

      expect(mocks.storageRepository.write).toHaveBeenCalledWith(`videos/${VIDEO_ID}/000000.part`, expect.any(Buffer));
      expect(mocks.mediaRepository.advanceUpload).toHaveBeenCalledWith(VIDEO_ID, 0, CHUNK, transaction);
      expect(result.upload.received).toBe(CHUNK);
      expect(mocks.jobRepository.queue).not.toHaveBeenCalled();
    });

    it('queues the video for conversion with its last chunk', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ upload_received: 8 }));

      const result = await sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 8, new Uint8Array(2), USER_ID);

      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(VIDEO_ID, { status: 'pending' }, transaction);
      expect(mocks.jobRepository.queue).toHaveBeenCalledWith(
        {
          name: JobName.ActivityVideoIngest,
          data: {
            videoId: VIDEO_ID,
            parts: [0, 1, 2].map((index) => `videos/${VIDEO_ID}/00000${index}.part`),
          },
        },
        { transaction },
      );
      expect(result.upload.received).toBe(10);
    });

    it('answers a chunk sent again with the upload as it is', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ upload_received: 8 }));

      const result = await sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 4, new Uint8Array(CHUNK), USER_ID);

      expect(result.upload.received).toBe(8);
      expect(mocks.storageRepository.write).not.toHaveBeenCalled();
    });

    it('answers a chunk sent again after the upload finished', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing', upload_received: 10 }));

      const result = await sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 8, new Uint8Array(2), USER_ID);

      expect(result.upload.received).toBe(10);
      expect(mocks.storageRepository.write).not.toHaveBeenCalled();
    });

    it('refuses a chunk that skips ahead', async () => {
      const { sut } = setup();

      await expect(sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 4, new Uint8Array(CHUNK), USER_ID)).rejects.toThrow(
        'Send the chunk at offset 0 first',
      );
    });

    it.each([
      ['an offset inside a chunk', 2, CHUNK],
      ['an offset past the end', 12, CHUNK],
      ['a chunk of the wrong size', 0, CHUNK - 1],
    ])('refuses %s', async (_name, offset, length) => {
      const { sut, mocks } = setup();

      await expect(sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, offset, new Uint8Array(length), USER_ID)).rejects.toThrow();
      expect(mocks.storageRepository.write).not.toHaveBeenCalled();
    });

    it('answers with the upload as it is when another request stored the chunk first', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.advanceUpload.mockResolvedValue(undefined);
      mocks.mediaRepository.getById
        .mockResolvedValueOnce(aVideo())
        .mockResolvedValueOnce(aVideo({ upload_received: CHUNK }));

      const result = await sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 0, new Uint8Array(CHUNK), USER_ID);

      expect(result.upload.received).toBe(CHUNK);
    });

    it('does not take chunks for a photo', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ kind: 'image' }));

      await expect(sut.receiveChunk(ACTIVITY_ID, VIDEO_ID, 0, new Uint8Array(CHUNK), USER_ID)).rejects.toThrow(
        `Video ${VIDEO_ID} does not exist`,
      );
    });
  });

  describe('handleIngest', () => {
    const parts = [`videos/${VIDEO_ID}/000000.part`, `videos/${VIDEO_ID}/000001.part`];

    it('joins the chunks into the original, hands it over and asks about it later', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'pending', upload_size: 8 }));
      mocks.mediaRepository.getFiles
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ variant: 'original', storage_path: `images/${VIDEO_ID}/original.mov` }]);
      mocks.storageRepository.readStream.mockImplementation((path: string) =>
        Promise.resolve({ stream: streamOf(path.includes('000001') ? 'efgh' : 'abcd'), size: 4 }),
      );

      await expect(sut.handleIngest({ videoId: VIDEO_ID, parts })).resolves.toBe(JobStatus.Success);

      expect(mocks.storageRepository.writeStream).toHaveBeenCalledWith(
        `images/${VIDEO_ID}/original.mov`,
        expect.any(ReadableStream),
        8,
      );
      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        VIDEO_ID,
        {
          // The SHA-256 of "abcdefgh".
          checksum: '9c56cc51b374c3ba189210d5b6d4bf57790d351c96c47c02190ecf1e430635ab',
          mime_type: 'video/quicktime',
          byte_size: 8,
        },
        transaction,
      );
      expect(mocks.storageRepository.delete.mock.calls.map(([path]) => path)).toEqual(parts);
      expect(mocks.videos.submit).toHaveBeenCalledWith(VIDEO_ID, expect.any(ReadableStream), 4, undefined);
      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        VIDEO_ID,
        expect.objectContaining({ status: 'processing', duration_ms: 83_000, width: 1080, height: 1920 }),
        transaction,
      );
      expect(mocks.jobRepository.queue).toHaveBeenCalledWith(
        { name: JobName.ActivityVideoCollect, data: { videoId: VIDEO_ID, polls: 0, resubmits: 0 } },
        { transaction, delaySeconds: collectDelaySeconds(0) },
      );
    });

    it('drops a video the activity already has', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'pending', upload_size: 8 }));
      mocks.mediaRepository.getByActivityChecksum.mockResolvedValue(aVideo({ id: 'another-video' }));

      await expect(sut.handleIngest({ videoId: VIDEO_ID, parts })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.mediaRepository.delete).toHaveBeenCalledWith(VIDEO_ID);
      expect(mocks.videos.submit).not.toHaveBeenCalled();
    });

    it('replaces a video that failed before with the new upload of it', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'pending', upload_size: 8 }));
      mocks.mediaRepository.getByActivityChecksum.mockResolvedValue(
        aVideo({ id: 'failed-video', status: 'failed', upload_size: 8 }),
      );
      mocks.mediaRepository.getFiles
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ variant: 'original', storage_path: 'images/failed-video/original.mov' }])
        .mockResolvedValue([{ variant: 'original', storage_path: `images/${VIDEO_ID}/original.mov` }]);

      await expect(sut.handleIngest({ videoId: VIDEO_ID, parts })).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.delete).toHaveBeenCalledExactlyOnceWith('failed-video', transaction);
      expect(mocks.jobRepository.queue).toHaveBeenCalledWith(
        {
          name: JobName.FileDelete,
          data: {
            paths: [
              'images/failed-video/original.mov',
              videoChunkPath('failed-video', 0),
              videoChunkPath('failed-video', 1),
            ],
          },
        },
        { transaction },
      );
      expect(mocks.videos.submit).toHaveBeenCalled();
    });

    it('marks a video the processor will not take as failed, without trying again', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'pending' }));
      mocks.mediaRepository.getFiles.mockResolvedValue([{ variant: 'original', storage_path: 'images/original.mov' }]);
      mocks.videos.submit.mockRejectedValue(new UnsupportedVideoError('The file has no video in it'));

      await expect(sut.handleIngest({ videoId: VIDEO_ID })).resolves.toBe(JobStatus.Failed);

      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(VIDEO_ID, {
        status: 'failed',
        error: 'The file has no video in it',
        progress: null,
      });
    });

    it('deletes the chunks of a video that was deleted in the meantime', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(undefined);

      await expect(sut.handleIngest({ videoId: VIDEO_ID, parts })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.storageRepository.delete.mock.calls.map(([path]) => path)).toEqual(parts);
    });

    it('deletes what a deleted video may have stored under its own id, and only that', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(undefined);
      mocks.mediaRepository.exists.mockResolvedValue(false);

      await expect(sut.handleIngest({ videoId: VIDEO_ID })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.storageRepository.delete.mock.calls.map(([path]) => path).toSorted()).toEqual(
        [
          'original.avi',
          'original.bin',
          'original.m4v',
          'original.mov',
          'original.mp4',
          'original.webm',
          'preview.jpg',
          'thumbnail.webp',
          'video.mp4',
        ].map((name) => `images/${VIDEO_ID}/${name}`),
      );
    });

    it.each([
      '',
      '..',
      '*',
      VIDEO_ID.slice(0, 8),
      `${VIDEO_ID}/..`,
      `{${VIDEO_ID}}`,
      'A'.repeat(8) + VIDEO_ID.slice(8),
    ])('deletes nothing for "%s", which is no id of a video', async (videoId) => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(undefined);
      mocks.mediaRepository.exists.mockResolvedValue(false);

      await sut.handleIngest({ videoId });
      await sut.handleCollect({ videoId, polls: 0 });

      expect(mocks.storageRepository.delete).not.toHaveBeenCalled();
    });

    it('tries again when a file of a deleted video cannot be deleted', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(undefined);
      mocks.mediaRepository.exists.mockResolvedValue(false);
      mocks.storageRepository.delete.mockRejectedValue(new Error('The storage is not there'));

      await expect(sut.handleIngest({ videoId: VIDEO_ID, parts })).rejects.toThrow('The storage is not there');
    });

    it('fails the video on a server that cannot convert it', async () => {
      const { sut, mocks } = setup({ processor: false });

      await expect(sut.handleIngest({ videoId: VIDEO_ID })).resolves.toBe(JobStatus.Failed);
      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        VIDEO_ID,
        expect.objectContaining({ status: 'failed' }),
      );
    });
  });

  describe('handleCollect', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('records the progress of a running conversion and asks again later', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing', progress: 0.1 }));

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 3 })).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(VIDEO_ID, { progress: 0.4 }, transaction);
      expect(mocks.jobRepository.queue).toHaveBeenCalledWith(
        { name: JobName.ActivityVideoCollect, data: { videoId: VIDEO_ID, polls: 4, resubmits: 0 } },
        { transaction, delaySeconds: collectDelaySeconds(4) },
      );
    });

    it('shows a video as processing again once the processor answers after an error', async () => {
      const { sut, mocks } = setup();
      const failed = aVideo({ status: 'failed', progress: null, error: 'The video processor is not reachable' });
      mocks.mediaRepository.getById.mockResolvedValue(failed);
      mocks.videos.status.mockResolvedValueOnce({ state: 'queued', progress: null });

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 3 })).resolves.toBe(JobStatus.Success);

      expect(mocks.mediaRepository.update).toHaveBeenCalledExactlyOnceWith(
        VIDEO_ID,
        { status: 'processing', progress: null, error: null },
        transaction,
      );
    });

    it('asks less often as a conversion goes on', () => {
      expect(collectDelaySeconds(0)).toBeLessThan(collectDelaySeconds(30));
      expect(collectDelaySeconds(30)).toBeLessThan(collectDelaySeconds(200));
    });

    it('asks every second at first, but not about the videos of an import', () => {
      expect([0, 1, 9, 10].map((polls) => collectDelaySeconds(polls))).toEqual([1, 1, 1, 5]);
      expect([0, 1, 9, 10].map((polls) => collectDelaySeconds(polls, true))).toEqual([5, 5, 5, 5]);
    });

    it.each([false, true])('gives up on a conversion after about twelve hours (import: %s)', (imported) => {
      const polls = Array.from({ length: COLLECT_POLL_LIMIT + 1 }, (_, index) => index);
      const hours = polls.reduce((seconds, poll) => seconds + collectDelaySeconds(poll, imported), 0) / 3600;
      expect(hours).toBeCloseTo(12, 1);
    });

    it('waits longer to ask again about the video of an import', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing' }));

      await sut.handleCollect({ videoId: VIDEO_ID, polls: 0 });
      await sut.handleCollect({ videoId: VIDEO_ID, polls: 0, imported: true });

      expect(mocks.jobRepository.queue).toHaveBeenNthCalledWith(1, expect.anything(), { transaction, delaySeconds: 1 });
      expect(mocks.jobRepository.queue).toHaveBeenNthCalledWith(2, expect.anything(), { transaction, delaySeconds: 5 });
    });

    it('gives up on a conversion that takes too long', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing' }));

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: COLLECT_POLL_LIMIT })).resolves.toBe(JobStatus.Failed);

      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        VIDEO_ID,
        expect.objectContaining({ status: 'failed', error: 'Converting the video took too long' }),
      );
      expect(mocks.videos.remove).toHaveBeenCalledWith(VIDEO_ID);
    });

    it('stores what a finished conversion made and announces the video', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing' }));
      const part = { bytes: 5, width: 720, height: 1280, mimeType: 'video/mp4' };
      mocks.videos.status.mockResolvedValue({
        state: 'done',
        result: {
          durationMs: 83_000,
          width: 1080,
          height: 1920,
          copied: false,
          parts: { video: part, preview: part, thumbnail: part },
        },
      });

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 9 })).resolves.toBe(JobStatus.Success);

      expect(mocks.storageRepository.writeStream.mock.calls.map(([path, , size]) => [path, size])).toEqual([
        [`images/${VIDEO_ID}/video.mp4`, 5],
        [`images/${VIDEO_ID}/preview.jpg`, 7],
        [`images/${VIDEO_ID}/thumbnail.webp`, 9],
      ]);
      expect(mocks.mediaRepository.upsertFiles).toHaveBeenCalled();
      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(
        VIDEO_ID,
        expect.objectContaining({ status: 'ready', duration_ms: 83_000 }),
        transaction,
      );
      expect(mocks.videos.remove).toHaveBeenCalledWith(VIDEO_ID);
      expect(mocks.eventRepository.emit).toHaveBeenCalledWith('ActivityUpdate', expect.anything());
    });

    it('records why a conversion failed', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing' }));
      mocks.videos.status.mockResolvedValue({ state: 'failed', error: 'ffmpeg gave up' });

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 1 })).resolves.toBe(JobStatus.Failed);

      expect(mocks.mediaRepository.update).toHaveBeenCalledWith(VIDEO_ID, {
        status: 'failed',
        progress: null,
        error: 'ffmpeg gave up',
      });
    });

    it('hands a video over again when the processor lost it', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing' }));
      mocks.videos.status.mockResolvedValue(undefined);

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 5, resubmits: 1 })).resolves.toBe(JobStatus.Success);

      expect(queuedJobs(mocks.jobRepository.queue)).toEqual([
        { name: JobName.ActivityVideoIngest, data: { videoId: VIDEO_ID, resubmits: 2 } },
      ]);
    });

    it('stops handing a video over after a few times', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(aVideo({ status: 'processing' }));
      mocks.videos.status.mockResolvedValue(undefined);

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 5, resubmits: 3 })).resolves.toBe(JobStatus.Failed);

      expect(mocks.jobRepository.queue).not.toHaveBeenCalled();
    });

    it('tells the processor to forget a video that was deleted', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getById.mockResolvedValue(undefined);

      await expect(sut.handleCollect({ videoId: VIDEO_ID, polls: 1 })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.videos.remove).toHaveBeenCalledWith(VIDEO_ID);
    });
  });

  describe('queueStaged', () => {
    const stage = {
      storagePath: 'temporary/takeout-video.mp4',
      originalName: 'ride.mp4',
      checksum: 'b'.repeat(64),
      sortOrder: 3,
      kind: 'video' as const,
      size: 1234,
    };

    it('turns a video from a takeout into a video of the activity', async () => {
      const { sut, mocks } = setup();

      await sut.queueStaged(ACTIVITY_ID, stage, transaction);

      expect(mocks.mediaRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'video', status: 'pending', checksum: stage.checksum, upload_size: 1234 }),
        transaction,
      );
      expect(queuedJobs(mocks.jobRepository.queue)).toEqual([
        { name: JobName.ActivityVideoIngest, data: { videoId: VIDEO_ID, parts: [stage.storagePath], imported: true } },
      ]);
    });

    it('keeps the mark of an import while it asks about the video and hands it over again', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getFiles.mockResolvedValue([
        { variant: 'original', storage_path: `images/${VIDEO_ID}/original.mp4` },
      ]);
      mocks.videos.status
        .mockResolvedValueOnce({ state: 'queued', progress: null })
        // The processor restarted and has forgotten the video.
        .mockResolvedValueOnce(undefined);
      // The job queued last, as the queue stores it.
      const last = <T>() => JSON.parse(JSON.stringify(queuedJobs(mocks.jobRepository.queue).at(-1)!.data)) as T;

      await sut.queueStaged(ACTIVITY_ID, stage, transaction);
      await sut.handleIngest(last());
      await sut.handleCollect(last());
      await sut.handleCollect(last());
      expect(last()).toEqual({ videoId: VIDEO_ID, resubmits: 1, imported: true });
      await sut.handleIngest(last());

      expect(last()).toEqual({ videoId: VIDEO_ID, polls: 0, resubmits: 1, imported: true });
      expect(mocks.jobRepository.queue).toHaveBeenLastCalledWith(expect.anything(), { transaction, delaySeconds: 5 });
      expect(mocks.videos.submit.mock.calls).toEqual([
        [VIDEO_ID, expect.any(ReadableStream), 4, true],
        [VIDEO_ID, expect.any(ReadableStream), 4, true],
      ]);
    });

    it('keeps the video the activity already has', async () => {
      const { sut, mocks } = setup();
      mocks.mediaRepository.getByActivityChecksum.mockResolvedValue(aVideo({ status: 'ready' }));

      await sut.queueStaged(ACTIVITY_ID, stage, transaction);

      expect(mocks.mediaRepository.create).not.toHaveBeenCalled();
      expect(queuedJobs(mocks.jobRepository.queue)).toEqual([
        { name: JobName.FileDelete, data: { paths: [stage.storagePath] } },
      ]);
    });

    it('drops the video on a server that does not convert videos', async () => {
      const { sut, mocks } = setup({ processor: false });

      await expect(sut.queueStaged(ACTIVITY_ID, stage, transaction)).resolves.toBeUndefined();

      expect(queuedJobs(mocks.jobRepository.queue)).toEqual([
        { name: JobName.FileDelete, data: { paths: [stage.storagePath] } },
      ]);
    });
  });
});
