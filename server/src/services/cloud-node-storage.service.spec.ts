import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { promiseService } from 'src/effect';
import { JobStatus } from 'src/enum';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { CloudNodeStorageService } from 'src/services/cloud-node-storage.service';
import { newServiceDeps } from 'test/utils';

describe(CloudNodeStorageService.name, () => {
  let storageDir: string;

  beforeEach(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-cloud-node-'));
  });
  afterEach(() => rm(storageDir, { recursive: true, force: true }));

  it('reports a file that only R2 has as not deleted, and deletes one on its own disk', async () => {
    const storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, new NodeCryptoRepository());
    const sut = promiseService(new CloudNodeStorageService(newServiceDeps({ storageRepository: storage })));

    await expect(sut.handleFileDelete({ paths: ['images/a.jpg'] })).rejects.toThrow('cannot delete files in R2');

    await storage.write('images/a.jpg', Buffer.from('photo'));
    await expect(sut.handleFileDelete({ paths: ['images/a.jpg'] })).resolves.toBe(JobStatus.Success);
    await expect(storage.read('images/a.jpg')).rejects.toThrow();
  });
});
