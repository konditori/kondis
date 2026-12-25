import { promiseService } from 'src/effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { CryptoRepository } from 'src/contracts/crypto.repository';
import type { JobRepository } from 'src/contracts/job.repository';
import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { ActivityType, JobName, JobStatus } from 'src/enum';
import type { ActivityRepository } from 'src/repositories/activity.repository';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import type { UploadRepository } from 'src/repositories/upload.repository';
import { WorkerUploadService } from 'src/services/worker-upload.service';
import type { KondisTransaction } from 'src/types';
import type { JobOf } from 'src/types/jobs';
import { newServiceDeps } from 'test/utils';

const activity = (name: string, bytes = name) => ({
  metadata: { itemKey: `activity:${name}`, originalName: `${name}.fit`, name, sport: null, tags: [] } as never,
  file: { originalname: `${name}.fit`, size: bytes.length, buffer: Buffer.from(bytes) },
});

describe(WorkerUploadService.name, () => {
  const checksum = 'a'.repeat(64);
  const userId = '00000000-0000-4000-8000-000000000001';
  const transaction = {} as KondisTransaction;
  const contents = Buffer.from('activity file');
  const baseJob: JobOf<JobName.ActivityUpload> = {
    userId,
    originalName: 'morning-run.fit',
    storagePath: 'temporary/activity.fit',
    checksum,
  };

  const readLimited = vi.fn(() => Promise.resolve(contents));
  const buildPath = vi.fn(() => '00/00/permanent.fit');
  const write = vi.fn(() => Promise.resolve());
  const deleteFile = vi.fn(() => Promise.resolve());
  const sha256 = vi.fn(() => Promise.resolve(checksum));
  const queue = vi.fn(() => Promise.resolve());
  const queueAll = vi.fn(() => Promise.resolve());
  const existingChecksums = vi.fn<() => Promise<Set<string>>>();
  const queueActivityFiles = vi.fn<TakeoutRepository['queueActivityFiles']>();
  const countQueuedFiles = vi.fn(() => Promise.resolve());
  const beginItem = vi.fn();
  const markQueued = vi.fn(() => Promise.resolve());
  const failItem = vi.fn(() => Promise.resolve(true));
  const getByChecksum = vi.fn();
  const getById = vi.fn(() => Promise.resolve({ status: 'pending' }));
  const createIfAbsent = vi.fn<() => Promise<{ id: string } | undefined>>(() => Promise.resolve({ id: 'upload-id' }));
  const getByUploadId = vi.fn();
  const withTransaction = vi.fn(async (fn: (trx: KondisTransaction) => Promise<unknown>) => fn(transaction));
  const emit = vi.fn(() => Promise.resolve());
  const completeItem = vi.fn(() => Promise.resolve());
  const setRequestState = vi.fn(() => Promise.resolve());
  const failRequest = vi.fn(() => Promise.resolve());

  const setup = () =>
    promiseService(
      new WorkerUploadService(
        newServiceDeps({
          storageRepository: { readLimited, buildPath, write, delete: deleteFile } as unknown as StorageRepository,
          cryptoRepository: { sha256 } as unknown as CryptoRepository,
          jobRepository: { queue, queueAll } as unknown as JobRepository,
          takeoutRepository: {
            beginItem,
            completeItem,
            countQueuedFiles,
            failItem,
            markQueued,
            queueActivityFiles,
          } as unknown as TakeoutRepository,
          uploadRepository: {
            existingChecksums,
            getByChecksum,
            getById,
            createIfAbsent,
            setRequestState,
            failRequest,
          } as unknown as UploadRepository,
          activityRepository: { getByUploadId } as unknown as ActivityRepository,
          databaseRepository: { withTransaction } as TransactionRepository,
          eventRepository: { emit } as RealtimeRepository,
        }),
      ),
    );

  beforeEach(() => {
    vi.clearAllMocks();
    readLimited.mockResolvedValue(contents);
    sha256.mockResolvedValue(checksum);
    getByChecksum.mockResolvedValue(undefined);
    createIfAbsent.mockResolvedValue({ id: 'upload-id' });
    getByUploadId.mockResolvedValue(undefined);
    existingChecksums.mockResolvedValue(new Set());
    beginItem.mockResolvedValue({ images: [] });
  });

  it('rejects jobs without an owner before reading storage', async () => {
    const service = setup();

    await expect(service.handleActivityUpload({ ...baseJob, userId: undefined })).rejects.toThrow(
      'Activity upload job has no owner',
    );
    expect(readLimited).not.toHaveBeenCalled();
  });

  it('rejects unsupported extensions before reading storage', async () => {
    const service = setup();

    await expect(service.handleActivityUpload({ ...baseJob, originalName: 'activity.csv' })).rejects.toThrow(
      'Unsupported activity upload extension: .csv',
    );
    expect(readLimited).not.toHaveBeenCalled();
  });

  it('rejects a supplied checksum that does not match the staged object', async () => {
    const service = setup();

    await expect(service.handleActivityUpload({ ...baseJob, checksum: 'b'.repeat(64) })).rejects.toThrow(
      `Activity upload checksum mismatch: expected ${'b'.repeat(64)}, got ${checksum}`,
    );
    expect(readLimited).toHaveBeenCalledWith(baseJob.storagePath, UPLOAD_LIMITS.activityFileBytes);
    expect(getByChecksum).toHaveBeenCalledWith('b'.repeat(64), userId);
    expect(write).not.toHaveBeenCalled();
  });

  it('writes the already-read object and transactionally creates and queues an upload with activity metadata', async () => {
    const service = setup();
    const images = [
      {
        originalName: 'photo.jpg',
        storagePath: 'temporary/photo.jpg',
        checksum: 'c'.repeat(64),
        caption: 'Finish line',
        sortOrder: 0,
      },
    ];
    const job: JobOf<JobName.ActivityUpload> = {
      ...baseJob,
      checksum: undefined,
      activityName: 'Morning run',
      activityDescription: 'Easy miles',
      activitySport: ActivityType.Run,
      activityTags: ['commute'],
      takeoutImportId: 'import-id',
      images,
    };

    await expect(service.handleActivityUpload(job)).resolves.toBe(JobStatus.Success);

    expect(getByChecksum).toHaveBeenCalledWith(checksum, userId);
    expect(buildPath).toHaveBeenCalledWith(userId, checksum, '.fit');
    expect(write).toHaveBeenCalledWith('00/00/permanent.fit', contents);
    expect(withTransaction).toHaveBeenCalledOnce();
    expect(createIfAbsent).toHaveBeenCalledWith(
      {
        checksum,
        original_name: baseJob.originalName,
        byte_size: contents.length,
        storage_path: '00/00/permanent.fit',
        user_id: userId,
      },
      transaction,
    );
    expect(queue).toHaveBeenCalledWith(
      {
        name: JobName.ActivityParse,
        data: {
          id: 'upload-id',
          images,
          takeoutImportId: 'import-id',
          activityName: 'Morning run',
          activityDescription: 'Easy miles',
          activitySport: 'run',
          activityTags: ['commute'],
        },
      },
      { transaction },
    );
    expect(deleteFile).toHaveBeenCalledWith(baseJob.storagePath);
  });

  it('skips an existing upload and reports its parsed activity while preserving images and progress', async () => {
    const service = setup();
    const images = [
      {
        originalName: 'photo.jpg',
        storagePath: 'temporary/photo.jpg',
        checksum: 'c'.repeat(64),
        sortOrder: 0,
      },
    ];
    getByChecksum.mockResolvedValue({ id: 'existing-upload' });
    getByUploadId.mockResolvedValue({ id: 'activity-id', name: 'Morning run', sport: 'run' });

    await expect(
      service.handleActivityUpload({
        ...baseJob,
        activityTags: ['commute'],
        images,
        takeoutImportId: 'import-id',
        takeoutItemKey: 'activity:morning-run.fit',
      }),
    ).resolves.toBe(JobStatus.Skipped);

    expect(getByChecksum).toHaveBeenCalledWith(checksum, userId);
    expect(emit).toHaveBeenCalledWith(
      'ActivityUploadSkipped',
      { id: 'activity-id', name: 'Morning run', sport: 'run' },
      baseJob.originalName,
    );
    expect(queue).toHaveBeenCalledWith({
      name: JobName.ActivityParse,
      data: {
        id: 'existing-upload',
        images,
        takeoutImportId: 'import-id',
        takeoutItemKey: 'activity:morning-run.fit',
        activityTags: ['commute'],
      },
    });
    expect(completeItem).toHaveBeenCalledWith('import-id', 'activity:morning-run.fit', 'duplicate');
    expect(write).not.toHaveBeenCalled();
    expect(withTransaction).not.toHaveBeenCalled();
    expect(deleteFile).toHaveBeenCalledWith(baseJob.storagePath);
  });

  it('treats a concurrent insert as a duplicate and advances takeout progress', async () => {
    const service = setup();
    getByChecksum
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: 'raced-upload' });
    createIfAbsent.mockResolvedValueOnce(undefined);

    await expect(
      service.handleActivityUpload({
        ...baseJob,
        takeoutImportId: 'import-id',
        takeoutItemKey: 'activity:morning-run.fit',
      }),
    ).resolves.toBe(JobStatus.Skipped);
    expect(getByChecksum).toHaveBeenCalledTimes(3);
    expect(getByChecksum).toHaveBeenLastCalledWith(checksum, userId, transaction);
    expect(completeItem).toHaveBeenCalledWith('import-id', 'activity:morning-run.fit', 'duplicate');
    expect(deleteFile).toHaveBeenCalledWith(baseJob.storagePath);
  });

  describe('with an upload request', () => {
    const uploadRequestId = '00000000-0000-4000-8000-000000000009';

    it('gives a new upload the request id and links the request in the same transaction', async () => {
      const service = setup();
      createIfAbsent.mockResolvedValue({ id: uploadRequestId });

      await expect(service.handleActivityUpload({ ...baseJob, uploadRequestId, source: 'zluggish' })).resolves.toBe(
        JobStatus.Success,
      );

      expect(createIfAbsent).toHaveBeenCalledWith(
        expect.objectContaining({ id: uploadRequestId, source: 'zluggish' }),
        transaction,
      );
      expect(setRequestState).toHaveBeenCalledWith(
        uploadRequestId,
        { status: 'accepted', uploadId: uploadRequestId },
        transaction,
      );
    });

    it('marks a byte-identical file as a duplicate of the earlier upload', async () => {
      const service = setup();
      getByChecksum.mockResolvedValue({ id: 'existing-upload' });

      await expect(service.handleActivityUpload({ ...baseJob, uploadRequestId })).resolves.toBe(JobStatus.Skipped);

      expect(setRequestState).toHaveBeenCalledWith(
        uploadRequestId,
        { status: 'duplicate', uploadId: 'existing-upload' },
        undefined,
      );
      expect(withTransaction).not.toHaveBeenCalled();
    });

    it('does not call a retried job that already stored its upload a duplicate', async () => {
      const service = setup();
      getByChecksum.mockResolvedValue({ id: uploadRequestId });

      await expect(service.handleActivityUpload({ ...baseJob, uploadRequestId })).resolves.toBe(JobStatus.Skipped);

      expect(setRequestState).toHaveBeenCalledWith(
        uploadRequestId,
        { status: 'accepted', uploadId: uploadRequestId },
        undefined,
      );
    });

    it('records why the job failed and still fails it so it can retry', async () => {
      const service = setup();

      await expect(
        service.handleActivityUpload({ ...baseJob, uploadRequestId, checksum: 'b'.repeat(64) }),
      ).rejects.toThrow('Activity upload checksum mismatch');

      expect(failRequest).toHaveBeenCalledWith(
        uploadRequestId,
        `Activity upload checksum mismatch: expected ${'b'.repeat(64)}, got ${checksum}`,
      );
    });
  });

  describe('submitTakeoutActivities', () => {
    beforeEach(() => {
      // Each file's checksum is its contents, so equal bytes have equal checksums.
      sha256.mockImplementation(((bytes: Buffer) => Promise.resolve(bytes.toString())) as never);
      queueActivityFiles.mockImplementation((_importId, _userId, files) =>
        Promise.resolve(files.map(({ itemKey }) => ({ itemKey, images: [], uploadId: `upload-${itemKey}` }))),
      );
    });

    it('stores the files, then registers them and queues their parsing in one transaction', async () => {
      await setup().submitTakeoutActivities('import', userId, [activity('one'), activity('two')]);

      expect(write).toHaveBeenCalledTimes(2);
      expect(withTransaction).toHaveBeenCalledOnce();
      expect(queueActivityFiles).toHaveBeenCalledExactlyOnceWith(
        'import',
        userId,
        [
          expect.objectContaining({ itemKey: 'activity:one', checksum: 'one', originalName: 'one.fit', byteSize: 3 }),
          expect.objectContaining({ itemKey: 'activity:two', checksum: 'two' }),
        ],
        transaction,
      );
      expect(queueAll).toHaveBeenCalledExactlyOnceWith(
        [
          {
            name: JobName.ActivityParse,
            data: {
              id: 'upload-activity:one',
              takeoutImportId: 'import',
              takeoutItemKey: 'activity:one',
              activityName: 'one',
            },
          },
          expect.objectContaining({ data: expect.objectContaining({ id: 'upload-activity:two' }) }),
        ],
        { transaction },
      );
      expect(countQueuedFiles).toHaveBeenCalledExactlyOnceWith('import', 2);
      expect(beginItem).not.toHaveBeenCalled();
    });

    it('does not store a file the user already has, and marks its item a duplicate', async () => {
      existingChecksums.mockResolvedValue(new Set(['one']));
      beginItem.mockResolvedValue({ images: [], existingUploadId: 'earlier' });

      await setup().submitTakeoutActivities('import', userId, [activity('one'), activity('two')]);

      expect(queueActivityFiles.mock.calls[0][2]).toMatchObject([{ itemKey: 'activity:two' }]);
      expect(write).toHaveBeenCalledOnce();
      expect(completeItem).toHaveBeenCalledExactlyOnceWith('import', 'activity:one', 'duplicate');
    });

    it('marks an item a duplicate when its upload turned up while the batch was stored', async () => {
      queueActivityFiles.mockResolvedValue([
        { itemKey: 'activity:one', images: [], uploadId: 'upload-one' },
        { itemKey: 'activity:copy', images: [] },
      ]);
      getByChecksum.mockResolvedValue({ id: 'upload-one' });

      await setup().submitTakeoutActivities('import', userId, [activity('one'), activity('copy', 'one')]);

      expect(queueAll).toHaveBeenCalledExactlyOnceWith([expect.anything()], { transaction });
      expect(completeItem).toHaveBeenCalledExactlyOnceWith('import', 'activity:copy', 'duplicate');
    });

    it('submits a batch that cannot be recorded one at a time, so one bad item fails alone', async () => {
      queueActivityFiles.mockRejectedValue(new Error('invalid byte sequence'));
      createIfAbsent.mockRejectedValueOnce(new Error('invalid byte sequence'));

      await setup().submitTakeoutActivities('import', userId, [activity('bad'), activity('good')]);

      expect(beginItem).toHaveBeenCalledTimes(2);
      expect(failItem).toHaveBeenCalledExactlyOnceWith('import', userId, 'activity:bad', expect.any(String));
      expect(markQueued).toHaveBeenCalledExactlyOnceWith('import', 'activity:good');
    });

    it('fails a file it does not take without holding back the rest', async () => {
      const refused = {
        ...activity('notes'),
        file: { originalname: 'notes.csv', size: 5, buffer: Buffer.from('notes') },
      };

      await setup().submitTakeoutActivities('import', userId, [refused, activity('one')]);

      expect(queueActivityFiles.mock.calls[0][2]).toMatchObject([{ itemKey: 'activity:one' }]);
      expect(failItem).toHaveBeenCalledExactlyOnceWith(
        'import',
        userId,
        'activity:notes',
        'Only .fit, .tcx and .gpx files are accepted',
      );
    });
  });
});
