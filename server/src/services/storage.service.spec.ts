import { describe, expect, it, vi } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import { JobStatus } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import { StorageService } from 'src/services/storage.service';
import { newServiceDeps, newTestService } from 'test/utils';

const setup = () => {
  const mocks = {
    storageRepository: {
      deleteTemporaryFilesOlderThan: vi.fn(() => Promise.resolve(['temporary/stale.fit'])),
      delete: vi.fn(() => Promise.resolve()),
    } as unknown as StorageRepository,
    takeoutRepository: {
      releaseArchives: vi.fn(() =>
        Promise.resolve([{ importId: 'b5a0d1d5-5a4d-4f4e-9d0b-0a7c1f2e3d4c', size: 40, chunkSize: 16 }]),
      ),
      markArchiveDeleted: vi.fn(() => Promise.resolve()),
    } as unknown as TakeoutRepository,
    jobRepository: {
      getReferencedTemporaryPaths: vi.fn(() => Promise.resolve(new Set(['temporary/pending.fit']))),
    } as unknown as JobRepository,
    logger: new ConsoleLogger({ logLevels: [] }),
  };
  return newTestService(
    StorageService,
    [
      newServiceDeps({
        storageRepository: mocks.storageRepository,
        jobRepository: mocks.jobRepository,
        takeoutRepository: mocks.takeoutRepository,
      }),
    ],
    mocks,
  );
};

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
});
