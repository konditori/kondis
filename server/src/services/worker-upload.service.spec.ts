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
  const getByChecksum = vi.fn();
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
          jobRepository: { queue } as unknown as JobRepository,
          takeoutRepository: { completeItem } as unknown as TakeoutRepository,
          uploadRepository: {
            getByChecksum,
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
});
