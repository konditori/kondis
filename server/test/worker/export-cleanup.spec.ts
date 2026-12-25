/// <reference types="@cloudflare/vitest-plugin/types" />

import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

import { promiseService } from 'src/effect';
import { JobStatus } from 'src/enum';
import { exportChunkPath } from 'src/export/chunked-object';
import { R2StorageRepository } from 'src/repositories/cloudflare/r2-storage.repository';
import type { ExportRepository } from 'src/repositories/export.repository';
import { ExportService } from 'src/services/export.service';
import { newServiceDeps } from 'test/utils';

describe('Files of a deleted export in R2', () => {
  it('removes every page of them, and no other file', async () => {
    const bucket = env.TEST_BUCKET;
    const storage = new R2StorageRepository({
      delete: (key) => bucket.delete(key),
      get: (key, options) => bucket.get(key, options),
      head: (key) => bucket.head(key),
      list: (options) => bucket.list({ ...options, limit: 2 }),
      put: (key, value) => bucket.put(key, value),
    });
    const gone = crypto.randomUUID();
    const other = exportChunkPath(crypto.randomUUID(), 1, 0);
    const paths = Array.from({ length: 5 }, (_, chunk) => exportChunkPath(gone, 1, chunk));
    await Promise.all([other, ...paths].map((path) => storage.write(path, Buffer.from('x'))));
    const list = vi.spyOn(storage, 'list');

    const missing = { markRunning: () => Promise.resolve(), get: () => Promise.resolve() };
    const sut = promiseService(
      new ExportService(newServiceDeps({ storageRepository: storage }), missing as unknown as ExportRepository),
    );
    await expect(sut.handleBuild({ exportId: gone, pass: 1 })).resolves.toBe(JobStatus.Skipped);

    expect(list).toHaveBeenCalledTimes(3);
    const { objects } = await bucket.list({ prefix: 'exports/' });
    expect(objects.map(({ key }) => key)).toEqual([other]);
  });
});
