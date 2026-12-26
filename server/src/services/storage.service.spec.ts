import { describe, expect, it, vi } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { JobName, JobStatus } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import type { MediaRepository } from 'src/repositories/media.repository';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import type { UserRepository } from 'src/repositories/user.repository';
import { StorageService, VIDEO_UPLOAD_RETENTION_MS } from 'src/services/storage.service';
import type { KondisTransaction } from 'src/types';
import { newServiceDeps, newTestService } from 'test/utils';

const transaction = {} as KondisTransaction;

const setup = () => {
  const mocks = {
    storageRepository: {
      deleteTemporaryFilesOlderThan: vi.fn(() => Promise.resolve(['temporary/stale.fit'])),
      delete: vi.fn(() => Promise.resolve()),
      list: vi.fn(),
    } as unknown as StorageRepository,
    takeoutRepository: {
      releaseArchives: vi.fn(() =>
        Promise.resolve([{ importId: 'b5a0d1d5-5a4d-4f4e-9d0b-0a7c1f2e3d4c', size: 40, chunkSize: 16 }]),
      ),
      markArchiveDeleted: vi.fn(() => Promise.resolve()),
    } as unknown as TakeoutRepository,
    mediaRepository: {
      listAbandonedUploads: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
      delete: vi.fn(() => Promise.resolve()),
    } as unknown as MediaRepository,
    jobRepository: {
      getReferencedTemporaryPaths: vi.fn(() => Promise.resolve(new Set(['temporary/pending.fit']))),
      queue: vi.fn(() => Promise.resolve()),
      queueAll: vi.fn(() => Promise.resolve()),
    } as unknown as JobRepository,
    databaseRepository: {
      withTransaction: vi.fn((fn: (trx: KondisTransaction) => Promise<unknown>) => fn(transaction)),
    } as unknown as TransactionRepository,
    userRepository: {
      listAvatars: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    } as unknown as UserRepository,
    logger: new ConsoleLogger({ logLevels: [] }),
  };
  return newTestService(
    StorageService,
    [
      newServiceDeps({
        storageRepository: mocks.storageRepository,
        databaseRepository: mocks.databaseRepository,
        jobRepository: mocks.jobRepository,
        takeoutRepository: mocks.takeoutRepository,
        mediaRepository: mocks.mediaRepository,
        userRepository: mocks.userRepository,
      }),
    ],
    mocks,
  );
};

const page = (...paths: string[]) => ({ objects: paths.map((path) => ({ path, size: 1 })) });

describe('StorageService', () => {
  it('protects temporary files referenced by runnable jobs during cleanup', async () => {
    const { sut, mocks } = setup();
    const referenced = new Set(['temporary/pending.fit']);

    await expect(sut.handleTemporaryFileCleanup()).resolves.toBe(JobStatus.Success);
    expect(mocks.storageRepository.deleteTemporaryFilesOlderThan).toHaveBeenCalledWith(expect.any(Date), referenced);
  });

  it('deletes every chunk of finished and abandoned takeout archives', async () => {
    const { sut, mocks } = setup();

    await expect(sut.handleTemporaryFileCleanup()).resolves.toBe(JobStatus.Success);
    expect(mocks.takeoutRepository.releaseArchives).toHaveBeenCalledWith(expect.any(Date), expect.any(String));
    expect(vi.mocked(mocks.storageRepository.delete).mock.calls.map(([path]) => path)).toEqual([
      'takeouts/b5a0d1d5-5a4d-4f4e-9d0b-0a7c1f2e3d4c/000000.part',
      'takeouts/b5a0d1d5-5a4d-4f4e-9d0b-0a7c1f2e3d4c/000001.part',
      'takeouts/b5a0d1d5-5a4d-4f4e-9d0b-0a7c1f2e3d4c/000002.part',
    ]);
    expect(mocks.takeoutRepository.markArchiveDeleted).toHaveBeenCalledWith('b5a0d1d5-5a4d-4f4e-9d0b-0a7c1f2e3d4c');
  });

  it('queues the profile pictures that have no small copy, and leaves out those whose file is gone', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.userRepository.listAvatars).mockResolvedValue([
      { id: 'old', avatar_path: 'avatars/old.webp', avatar_size: 10 },
      { id: 'done', avatar_path: 'avatars/done.webp', avatar_size: 20 },
      { id: 'replaced', avatar_path: 'avatars/replaced.webp', avatar_size: 30 },
      { id: 'gone', avatar_path: 'avatars/gone.webp', avatar_size: 40 },
    ]);
    vi.mocked(mocks.storageRepository.list)
      .mockResolvedValueOnce({ ...page('avatars/done.webp', 'avatars/old.webp'), cursor: 'next' })
      .mockResolvedValueOnce(page('avatars/done-256-20.webp', 'avatars/replaced.webp', 'avatars/replaced-256-29.webp'));

    await expect(sut.handleTemporaryFileCleanup()).resolves.toBe(JobStatus.Success);

    expect(mocks.storageRepository.list).toHaveBeenLastCalledWith('avatars/', 'next');
    expect(mocks.jobRepository.queueAll).toHaveBeenCalledExactlyOnceWith([
      { name: JobName.UserAvatarUpload, data: { userId: 'old' } },
      { name: JobName.UserAvatarUpload, data: { userId: 'replaced' } },
    ]);
  });

  it('deletes video uploads that stopped three days ago, with the chunks they received', async () => {
    const { sut, mocks } = setup();
    const videoId = '6f1f8a2e-3c4b-4d5e-8f60-718293a4b5c6';
    vi.mocked(mocks.mediaRepository.listAbandonedUploads).mockResolvedValue([
      { id: videoId, kind: 'video', status: 'uploading', upload_size: 40, upload_chunk_size: 16 },
    ] as never);
    const before = Date.now();

    await expect(sut.handleTemporaryFileCleanup()).resolves.toBe(JobStatus.Success);

    const after = Date.now();
    const [cutoff] = vi.mocked(mocks.mediaRepository.listAbandonedUploads).mock.calls[0] as unknown as [Date];
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - VIDEO_UPLOAD_RETENTION_MS);
    expect(cutoff.getTime()).toBeLessThanOrEqual(after - VIDEO_UPLOAD_RETENTION_MS);
    expect(mocks.mediaRepository.delete).toHaveBeenCalledWith(videoId, transaction);
    // By a job, which tries again when storage does not answer.
    const paths = [0, 1, 2].map((part) => `videos/${videoId}/00000${part}.part`);
    expect(mocks.jobRepository.queue).toHaveBeenCalledExactlyOnceWith(
      { name: JobName.FileDelete, data: { paths } },
      { transaction },
    );
  });
});
