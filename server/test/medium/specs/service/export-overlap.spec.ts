import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from 'src/auth';
import { promiseService, runEffect } from 'src/effect';
import { DataExportScope, DataExportStatus, JobStatus, QueueName, StreamType } from 'src/enum';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { ExportRepository } from 'src/repositories/export.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { ExportService } from 'src/services/export.service';
import { JobService } from 'src/services/job.service';
import { PostgresJobService } from 'src/services/postgres-job.service';
import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const ATTEMPT = /-[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}(?=\/|\.index)/;

const nameless = (paths: string[]) => paths.map((path) => path.replace(ATTEMPT, ''));

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

// Two attempts at one export overlap when the first stops for longer than its lease, as when the computer sleeps: the
// job goes to a second attempt, and then the first goes on.
describe('Attempts at an export that overlap', () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  let storageDir: string;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-export-overlap-'));
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
    await rm(storageDir, { recursive: true, force: true });
  });

  // A server with its real job table. `beforeChunk` can hold its writes up.
  const server = (beforeChunk?: () => Promise<void>) => {
    const storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, new NodeCryptoRepository());
    if (beforeChunk) {
      const write = storage.write.bind(storage);
      storage.write = async (path, contents) => {
        if (path.endsWith('.chunk')) {
          await beforeChunk();
        }
        return write(path, contents);
      };
    }
    const jobRepository = new PostgresJobRepository(db, true);
    const deps = newServiceDeps({
      storageRepository: storage,
      jobRepository,
      cryptoRepository: new NodeCryptoRepository(),
    });
    const repository = new ExportRepository(db);
    const exports = new ExportService(deps, repository);
    const service = new JobService(deps, {
      DataExportBuild: (data: Parameters<typeof exports.handleBuild>[0]) => exports.handleBuild(data),
    } as never);
    const jobs = new PostgresJobService(jobRepository, service.execute.bind(service), {
      hasHandler: service.hasHandler.bind(service),
    });
    return {
      sut: promiseService(exports),
      storage,
      repository,
      reclaimStaleJobs: () => runEffect(jobs.reclaimStaleJobs()),
      // One job at a time, so a server that is held up does not take the other's jobs too.
      runQueue: () => runEffect(jobs.runQueue(QueueName.Storage, { slots: 1, lingerMs: 100 })),
    };
  };

  // A server that stops at its first chunk until it is let go.
  const heldServer = () => {
    const held = gate();
    const reached = gate();
    const slow = server(async () => {
      reached.open();
      await held.opened;
    });
    return { ...slow, goOn: held.open, reached: reached.opened };
  };

  // An export with `parts: 'many'` needs a part, and so a pass, for each activity.
  const seed = async ({ parts }: { parts: 'one' | 'many' }) => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    for (let index = 0; index < 4; index += 1) {
      await factory.newActivity(user.id, new Date(Date.UTC(2026, 0, index + 1)), `Run ${index}`, [
        { type: StreamType.Time, data: Array.from({ length: 500 }, (_, second) => second) },
      ]);
    }
    await sql`UPDATE activity SET created_at = now() - interval '1 hour'`.execute(db);
    const { id } = await server().sut.create(user, { scope: DataExportScope.User });
    if (parts === 'many') {
      await db.updateTable('data_export').set({ part_size_limit: 1 }).where('id', '=', id).execute();
    }
    return { user, id };
  };

  // Makes the attempts write different bytes.
  const editActivities = () =>
    sql`UPDATE activity SET description = repeat('A long new description. ', 40)`.execute(db);

  const expireLease = async (by: ReturnType<typeof server>) => {
    await sql`UPDATE background_job SET lease_expires_at = now() - interval '1 second' WHERE state = 'active'`.execute(
      db,
    );
    expect(await by.reclaimStaleJobs()).toBe(1);
    await sql`UPDATE background_job SET start_after = now() WHERE state = 'retry'`.execute(db);
  };

  const stored = async (id: string) => {
    const { objects } = await server().storage.list(`exports/${id}/`);
    return objects.map(({ path }) => path.slice(`exports/${id}/`.length));
  };

  // Every part downloads as the zip its size and checksum promise, and no other file is left. Returns how many.
  const expectWhole = async (user: AuthenticatedUser, id: string) => {
    const { sut } = server();
    const { status, parts } = await sut.get(user, id);
    expect(status).toBe(DataExportStatus.Ready);
    for (const part of parts) {
      const { file } = await sut.openPart(user, id, part.index);
      const bytes = new Uint8Array(await new Response(file.stream() as ReadableStream).arrayBuffer());
      expect(createHash('sha256').update(bytes).digest('hex'), `part ${part.index}`).toBe(part.sha256);
      const entries = await new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false }).getEntries();
      expect(entries).toHaveLength(part.files);
    }
    expect(nameless(await stored(id))).toEqual(
      parts.map(({ index }) => `part-${String(index).padStart(3, '0')}/000000.chunk`),
    );
    return parts.length;
  };

  // Rewrites an export as a server from before attempts had names left it.
  const removeAttemptNames = async (id: string) => {
    const { storage } = server();
    const paths = await stored(id);
    const named = paths.filter((path) => ATTEMPT.test(path));
    for (const path of named) {
      const from = `exports/${id}/${path}`;
      await storage.write(from.replace(ATTEMPT, ''), await storage.read(from));
      await storage.delete(from);
    }
    await sql`
      UPDATE data_export SET parts = (SELECT jsonb_agg(part - 'attempt') FROM jsonb_array_elements(parts) AS part)
    `.execute(db);
    expect(await stored(id)).toEqual(nameless(paths));
  };

  it.each(['one', 'many'] as const)('keeps an export of %s part(s) that the second attempt finished', async (parts) => {
    const { user, id } = await seed({ parts });
    const first = heldServer();
    const running = first.runQueue();
    await first.reached;
    await editActivities();

    const second = server();
    await expireLease(second);
    await second.runQueue();
    const count = await expectWhole(user, id);
    first.goOn();
    await running;

    expect(await expectWhole(user, id)).toBe(count);
  });

  it('keeps an export that the first attempt finished while the second was writing', async () => {
    const { user, id } = await seed({ parts: 'one' });
    const first = heldServer();
    const running = first.runQueue();
    await first.reached;
    await editActivities();

    const second = heldServer();
    await expireLease(second);
    const again = second.runQueue();
    await second.reached;
    first.goOn();
    await running;
    second.goOn();
    await again;

    await expectWhole(user, id);
  });

  // A pass can queue the next one and then fail to record its own end.
  it('goes on when a finished pass is run again while the next one writes', async () => {
    const { user, id } = await seed({ parts: 'many' });
    const plain = server();
    await plain.sut.handleBuild({ exportId: id, pass: 0 });
    await sql`DELETE FROM background_job WHERE payload #>> '{data,pass}' = '0'`.execute(db);
    const next = heldServer();
    const running = next.runQueue();
    await next.reached;
    await editActivities();

    // Its request for the next pass is dropped, since that one is running.
    await plain.sut.handleBuild({ exportId: id, pass: 0 });
    next.goOn();
    await running;
    await plain.runQueue();

    await expectWhole(user, id);
  });

  it.each(['is deleted', 'expires'])('removes what a cut-off attempt left when the export %s', async (when) => {
    const { user, id } = await seed({ parts: 'many' });
    const { sut, storage, repository, runQueue } = server();
    const left = [`exports/${id}/part-001-killed/000000.chunk`, `exports/${id}/part-002-killed.index.jsonl`];
    for (const path of left) {
      await storage.write(path, Buffer.from('x'));
    }
    await runQueue();
    await expect(sut.get(user, id)).resolves.toMatchObject({ status: DataExportStatus.Ready });

    if (when === 'expires') {
      await db
        .updateTable('data_export')
        .set({ expires_at: new Date(Date.now() - 1000) })
        .execute();
      await sut.handleCleanup();
    } else {
      await sut.delete(user, id);
    }
    expect(await repository.get(id)).toBeUndefined();
    expect(await stored(id)).toEqual([]);
  });

  // The self-hosted store reads the record of every stored file for one listing, and answers nobody else meanwhile.
  it('writes and finishes a takeout without listing the stored files', async () => {
    const { user, id } = await seed({ parts: 'many' });
    const { storage, runQueue } = server();
    const list = vi.spyOn(storage, 'list');
    await runQueue();

    expect(list).not.toHaveBeenCalled();
    expect(await expectWhole(user, id)).toBeGreaterThan(2);
  });

  it('finishes an export although its file records cannot be removed', async () => {
    const { user, id } = await seed({ parts: 'one' });
    const { sut, storage } = server();
    vi.spyOn(storage, 'delete').mockRejectedValue(new Error('Storage is away'));

    await expect(sut.handleBuild({ exportId: id, pass: 0 })).resolves.toBe(JobStatus.Success);
    await expect(sut.get(user, id)).resolves.toMatchObject({ status: DataExportStatus.Ready });
  });

  it('keeps the files of a recorded part when its attempt fails afterwards', async () => {
    const { user, id } = await seed({ parts: 'one' });
    const { sut, repository } = server();
    const complete = repository.complete.bind(repository);
    vi.spyOn(repository, 'complete').mockImplementation(async (...args) => {
      await complete(...args);
      throw new Error('Connection terminated');
    });

    await expect(sut.handleBuild({ exportId: id, pass: 0 })).rejects.toThrow('Connection terminated');
    const { parts } = await sut.get(user, id);
    expect(parts).toHaveLength(1);
    expect(nameless(await stored(id))).toContain('part-001/000000.chunk');
  });

  it('does not finish an export that was marked failed or deleted', async () => {
    const { user, id } = await seed({ parts: 'one' });
    const { sut, repository } = server();
    await repository.markRunning(id);
    await repository.fail(id, 'It stopped');
    await repository.complete(id, new Date());
    await expect(sut.get(user, id)).resolves.toMatchObject({ status: DataExportStatus.Failed, completedAt: null });

    await repository.delete(id);
    await repository.complete(id, new Date());
    expect(await repository.get(id)).toBeUndefined();
  });

  it('downloads an export finished before attempts had names', async () => {
    const { user, id } = await seed({ parts: 'many' });
    await server().runQueue();
    await removeAttemptNames(id);

    await expectWhole(user, id);
  });

  it('goes on with an export begun before attempts had names', async () => {
    const { user, id } = await seed({ parts: 'many' });
    const plain = server();
    await plain.sut.handleBuild({ exportId: id, pass: 0 });
    await plain.sut.handleBuild({ exportId: id, pass: 1 });
    await removeAttemptNames(id);
    await plain.runQueue();

    expect(await expectWhole(user, id)).toBeGreaterThan(2);
    const paths = await stored(id);
    expect(paths.slice(0, 2)).toEqual(['part-001/000000.chunk', 'part-002/000000.chunk']);
    expect(paths.slice(2).every((path) => ATTEMPT.test(path))).toBe(true);
  });
});
