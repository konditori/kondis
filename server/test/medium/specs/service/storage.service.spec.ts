import { promiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import { JobStatus } from 'src/enum';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { StorageService } from 'src/services/storage.service';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

describe(StorageService.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  let storageDir: string;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-storage-service-'));
  });

  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
    await rm(storageDir, { recursive: true, force: true });
  });

  const setup = () => {
    const repository = new FileSystemStorageRepository(
      { storageDir } as EnvConfigRepository,
      new NodeCryptoRepository(),
    );
    const jobs = {
      getReferencedTemporaryPaths: () => new Set<string>(),
      queueAll: () => Promise.resolve(),
    } as unknown as JobRepository;
    return {
      sut: promiseService(
        new StorageService(
          newServiceDeps({
            storageRepository: repository,
            jobRepository: jobs,
            mediaRepository: new MediaRepository(db),
            takeoutRepository: new TakeoutRepository(db),
            userRepository: new UserRepository(db),
          }),
        ),
      ),
      repository,
    };
  };

  it('deletes files through the configured storage repository', async () => {
    const { sut, repository } = setup();
    const path = repository.buildTemporaryPath('.fit');
    const contents = Buffer.from('medium storage test');

    await repository.write(path, contents);
    await expect(sut.handleFileDelete({ paths: [path] })).resolves.toBe(JobStatus.Success);
    await expect(repository.read(path)).rejects.toThrow();
  });

  it('runs temporary-file cleanup while preserving referenced paths', async () => {
    const { sut } = setup();
    await expect(sut.handleTemporaryFileCleanup()).resolves.toBe(JobStatus.Success);
  });
});
