import { Effect } from 'effect';

import type { AuthenticatedUser } from 'src/auth';
import type { StorageFile, StorageRepository } from 'src/contracts/storage.repository';
import type { DataExport } from 'src/db/schema';
import type { DataExportCreateDto, DataExportDto } from 'src/dtos/export.dto';
import { effectRepository, fromPromise, type EffectRepository } from 'src/effect';
import { DataExportScope, DataExportStatus, JobName, JobStatus, UserRole } from 'src/enum';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, type AppError } from 'src/errors';
import { ExportPartSequence, type FinishedPart } from 'src/export/archive';
import {
  ChunkedObjectWriter,
  EXPORT_CHUNK_BYTES,
  exportChunkPath,
  exportIndexPath,
  exportPrefix,
  openChunkedObject,
} from 'src/export/chunked-object';
import {
  DEFAULT_EXPORT_PART_SIZE,
  EXPORT_FORMAT,
  EXPORT_PART_SIZES,
  EXPORT_RETENTION_MS,
  exportPartName,
  jsonEntry,
  textEntry,
  toDate,
} from 'src/export/format';
import { ServerExportWriter } from 'src/export/server-export';
import type { ExportCursor, ExportFileRecord, ExportPart, ExportProgress } from 'src/export/types';
import { UserTakeoutWriter } from 'src/export/user-takeout';
import type { ExportRepository } from 'src/repositories/export.repository';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import type { JobOf } from 'src/types/jobs';
import { asErrorMessage } from 'src/utils/misc';

// An export nothing has moved for this long lost its job; it is marked failed so its person can start another.
const STALE_EXPORT_MS = 2 * 60 * 60 * 1000;
// A pass closes its part and queues the next one after this long. workerd ends a job after 10 to 15 minutes, and the
// part being written is then lost.
const EXPORT_PASS_MS = 5 * 60 * 1000;
// A queued or running export is kept at least this long even if its job is slow, before being treated as expired.
const UNFINISHED_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
// The clean-up runs every hour, but searches storage for files of removed exports only in this one. The self-hosted
// store reads the record of every stored file for one listing, and answers nobody else meanwhile.
const LEFTOVER_SEARCH_HOUR_UTC = 4;

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ENOTDIR');

const firstCursor = (scope: DataExportScope): ExportCursor =>
  scope === DataExportScope.User ? { section: 'meta' } : { section: 'database' };

type IndexLine = ExportFileRecord | { missing: string; part: number };

/**
Takeouts of a person's own data and, for admins, exports of the whole server. A job writes each export as zip
parts in passes of one part, stores every part as chunk objects, and serves the parts for download until they
expire.
*/
export class ExportService extends BaseService {
  private readonly exports: EffectRepository<ExportRepository>;
  private readonly rawStorage: StorageRepository;

  constructor(
    deps: BaseServiceDeps,
    private readonly exportRepository: ExportRepository,
  ) {
    super(deps);
    this.exports = effectRepository(exportRepository);
    this.rawStorage = deps.storageRepository;
  }

  create(user: AuthenticatedUser, input: DataExportCreateDto): Effect.Effect<DataExportDto, AppError> {
    return Effect.gen(this, function* () {
      if (input.scope === DataExportScope.Server && user.role !== UserRole.Admin) {
        return yield* Effect.fail(new ForbiddenError({ message: 'Only admins can export the whole server' }));
      }
      const partSize = input.partSize ?? DEFAULT_EXPORT_PART_SIZE;
      if (!(EXPORT_PART_SIZES as readonly number[]).includes(partSize)) {
        return yield* Effect.fail(new BadRequestError({ message: 'Unsupported part size' }));
      }
      const id = this.cryptoRepository.uuid();
      const created = yield* this.exports.create({
        id,
        user_id: user.id,
        scope: input.scope,
        part_size_limit: partSize,
        expires_at: new Date(Date.now() + UNFINISHED_RETENTION_MS),
      });
      if (!created) {
        return yield* Effect.fail(
          new ConflictError({ message: 'An export is already being prepared. Wait for it to finish first.' }),
        );
      }
      yield* this.jobRepository.queue({ name: JobName.DataExportBuild, data: { exportId: id, pass: 0 } });
      return this.toDto(created);
    });
  }

  list(user: AuthenticatedUser): Effect.Effect<DataExportDto[], AppError> {
    return this.exports
      .list(user.id, user.role === UserRole.Admin)
      .pipe(Effect.map((rows) => rows.map((row) => this.toDto(row))));
  }

  get(user: AuthenticatedUser, id: string): Effect.Effect<DataExportDto, AppError> {
    return this.findVisible(user, id).pipe(Effect.map((row) => this.toDto(row)));
  }

  delete(user: AuthenticatedUser, id: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const row = yield* this.findVisible(user, id);
      yield* this.exports.delete(row.id);
      yield* this.deleteObjects(row.id);
    });
  }

  /**
  Part `index` of a finished export as one file for a ranged download, with the name to save it as.
  */
  openPart(
    user: AuthenticatedUser,
    id: string,
    index: number,
  ): Effect.Effect<{ file: StorageFile; name: string; sha256: string }, AppError> {
    return Effect.gen(this, function* () {
      const row = yield* this.findVisible(user, id);
      if (row.status !== DataExportStatus.Ready) {
        return yield* Effect.fail(new ConflictError({ message: 'The export is not ready yet' }));
      }
      const part = row.parts.find((candidate) => candidate.index === index);
      if (!part) {
        return yield* Effect.fail(new NotFoundError({ message: 'The export has no such part' }));
      }
      const storage = this.rawStorage;
      const file = openChunkedObject(part, toDate(row.completed_at ?? row.created_at), async (chunk, start, length) =>
        storage.readRange(exportChunkPath(row.id, part.index, chunk, part.attempt), start, length),
      );
      return { file, name: exportPartName(row.scope, toDate(row.created_at), part.index), sha256: part.sha256 };
    });
  }

  /**
  One pass of an export: writes the next part, until it is full or the pass has run long enough, or for a server
  export's database section as many as the snapshot needs. Then it queues the next pass or, once everything is
  written, adds the manifest and marks the export ready.
  */
  handleBuild({ exportId, pass }: JobOf<JobName.DataExportBuild>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const row = yield* this.exports.markRunning(exportId);
      if (!row) {
        yield* this.deleteObjectsIfGone(exportId);
        this.logger.log(`Export ${exportId} is finished or gone; skipping pass ${pass}`);
        return JobStatus.Skipped;
      }
      const attempt = this.cryptoRepository.uuid();
      const written: string[] = [];
      const done = yield* fromPromise(() => this.runPass(row, attempt, written)).pipe(
        Effect.catchAll((error) => this.giveWay(row, attempt, written, error)),
      );
      if (yield* this.deleteObjectsIfGone(exportId)) {
        this.logger.log(`Export ${exportId} was deleted while it was written`);
        return JobStatus.Success;
      }
      if (done) {
        this.logger.log(`Export ${exportId} is ready`);
        return JobStatus.Success;
      }
      yield* this.jobRepository.queue({ name: JobName.DataExportBuild, data: { exportId, pass: pass + 1 } });
      return JobStatus.Success;
    });
  }

  /**
  Deletes expired exports with their files, marks exports whose job was lost as failed, and once a day
  removes objects of exports that no longer exist.
  */
  handleCleanup(): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const now = new Date();
      const rows = yield* this.exports.listExpired(now, new Date(now.getTime() - STALE_EXPORT_MS));
      let deleted = 0;
      for (const row of rows) {
        if (toDate(row.expires_at) <= now) {
          yield* this.exports.delete(row.id);
          yield* this.deleteObjects(row.id);
          deleted += 1;
        } else {
          yield* this.exports.fail(row.id, 'The export stopped making progress. Start a new one.');
        }
      }
      const orphans = now.getUTCHours() === LEFTOVER_SEARCH_HOUR_UTC ? yield* this.deleteOrphanedObjects() : 0;
      this.logger.log(`Deleted ${deleted} expired export(s) and the files of ${orphans} removed one(s)`);
      return JobStatus.Success;
    });
  }

  // Whether the export is complete after this pass. `attempt` names what the pass writes, and `written`
  // collects the paths of it.
  private async runPass(row: DataExport, attempt: string, written: string[]): Promise<boolean> {
    const storage = this.rawStorage;
    const write = (path: string, contents: Buffer): Promise<void> => {
      written.push(path);
      return storage.write(path, contents);
    };
    const createdAt = toDate(row.created_at);
    const format = EXPORT_FORMAT[row.scope];
    const progress: ExportProgress = { ...row.progress };
    const committed: ExportPart[] = [...row.parts];
    const exportId = row.id;
    const repository = this.exportRepository;

    const parts = new ExportPartSequence(
      committed.length + 1,
      format.root,
      Number(row.part_size_limit),
      {
        open: (index) =>
          new ChunkedObjectWriter(
            (chunk, bytes) => write(exportChunkPath(exportId, index, chunk, attempt), Buffer.from(bytes)),
            EXPORT_CHUNK_BYTES,
          ),
        commit: async (finished: FinishedPart[], cursor: ExportCursor) => {
          for (const { part, files, missing } of finished) {
            const lines: IndexLine[] = [...files, ...missing.map((path) => ({ missing: path, part: part.index }))];
            await write(
              exportIndexPath(exportId, part.index, attempt),
              Buffer.from(lines.map((line) => JSON.stringify(line)).join('\n')),
            );
          }
          progress.missing = (progress.missing ?? 0) + finished.reduce((sum, item) => sum + item.missing.length, 0);
          const recorded = finished.map(({ part }) => ({ ...part, attempt }));
          if (!(await repository.commitParts(exportId, recorded, cursor, progress))) {
            throw new Error('Another attempt wrote this part first, or the export is finished or gone');
          }
          committed.push(...recorded);
        },
      },
      createdAt,
      Date.now() + EXPORT_PASS_MS,
    );

    const files = {
      read: async (path: string): Promise<Uint8Array | undefined> => {
        try {
          return await storage.read(path);
        } catch (error) {
          if (isMissing(error)) {
            return undefined;
          }
          throw error;
        }
      },
      stream: async (path: string): Promise<ReadableStream<Uint8Array> | undefined> => {
        try {
          const { stream } = await storage.readStream(path);
          return stream;
        } catch (error) {
          if (isMissing(error)) {
            return undefined;
          }
          throw error;
        }
      },
      list: (prefix: string, cursor?: string, limit?: number) => storage.list(prefix, cursor, limit),
    };

    const cursor = row.cursor ?? firstCursor(row.scope);
    if (cursor.section === 'done') {
      // The last pass wrote the manifest but stopped before marking the export ready.
      await repository.complete(exportId, new Date(Date.now() + EXPORT_RETENTION_MS));
      return true;
    }
    const next =
      row.scope === DataExportScope.User
        ? await new UserTakeoutWriter(repository, files, row.user_id, createdAt, progress).pass(cursor, parts)
        : await new ServerExportWriter(repository, files, progress).pass(cursor, parts);

    if (next.section !== 'done') {
      await parts.finish();
      return false;
    }

    // Everything is written: the manifest and checksums go into the last part, after everything they describe.
    const records: ExportFileRecord[] = [];
    const missing: string[] = [];
    for (const part of committed) {
      const index = await storage.read(exportIndexPath(exportId, part.index, part.attempt));
      const text = index.toString('utf8');
      for (const line of text.split('\n')) {
        if (!line) {
          continue;
        }
        const parsed = JSON.parse(line) as IndexLine;
        if ('missing' in parsed) {
          missing.push(parsed.missing);
        } else {
          records.push(parsed);
        }
      }
    }
    records.push(...parts.currentFiles);
    missing.push(...parts.currentMissing);
    const lastIndex = parts.currentIndex;
    const user = await repository.getUser(row.user_id);
    const manifest = {
      format: format.format,
      format_version: format.version,
      export_id: exportId,
      scope: row.scope,
      created_at: createdAt.toISOString(),
      completed_at: new Date().toISOString(),
      ...(row.scope === DataExportScope.User
        ? { user: user ? { id: user.id, name: `${user.first_name} ${user.last_name}`.trim() } : null }
        : { requested_by: user ? { id: user.id, name: `${user.first_name} ${user.last_name}`.trim() } : null }),
      parts: [
        ...committed.map((part) => ({
          index: part.index,
          name: exportPartName(row.scope, createdAt, part.index),
          bytes: part.size,
          sha256: part.sha256,
          files: part.files,
        })),
        // This part's own size and checksum cannot be inside it; the download page and API give them.
        { index: lastIndex, name: exportPartName(row.scope, createdAt, lastIndex), bytes: null, sha256: null },
      ],
      files: records.length,
      bytes: records.reduce((total, record) => total + record.size, 0),
      counts: {
        activities: progress.activities ?? 0,
        photos: progress.photos ?? 0,
        tables: progress.tables ?? 0,
        rows: progress.rows ?? 0,
        files: progress.files ?? 0,
      },
      missing_files: missing,
      checksums: 'checksums.sha256',
    };
    const byPath = new Map(records.map((record) => [record.path, record]));
    // eslint-disable-next-line unicorn/prefer-iterator-to-array
    const checksums = [...byPath.keys()]
      .toSorted()
      .map((path) => `${byPath.get(path)!.sha256}  ${path}\n`)
      .join('');
    await parts.add([jsonEntry('manifest.json', manifest), textEntry('checksums.sha256', checksums)], { force: true });
    parts.checkpoint({ section: 'done' });
    await parts.finish();
    await repository.complete(exportId, new Date(Date.now() + EXPORT_RETENTION_MS));
    for (const part of committed) {
      await storage.delete(exportIndexPath(exportId, part.index, part.attempt)).catch(() => {});
    }
    return true;
  }

  /**
  What a failed attempt does when another one has overtaken it: removes its own files and leaves the export to the
  other. The next pass still has to be queued, because the other attempt's request for it is dropped while this job
  runs. Any other failure is passed on, and so is that of an attempt with a recorded part, whose files must stay.
  */
  private giveWay(
    row: DataExport,
    attempt: string,
    written: readonly string[],
    error: AppError,
  ): Effect.Effect<false, AppError> {
    return Effect.gen(this, function* () {
      const now = yield* this.exports.get(row.id);
      if (now) {
        const overtaken = now.status !== DataExportStatus.Running || now.parts.length > row.parts.length;
        if (!overtaken || now.parts.some((part) => part.attempt === attempt)) {
          return yield* Effect.fail(error);
        }
        this.logger.warn(`Export ${row.id} went on without one of its attempts: ${asErrorMessage(error)}`);
        // What cannot be removed goes with the export.
        yield* Effect.forEach(written, (path) => Effect.ignore(this.storageRepository.delete(path)), {
          concurrency: 8,
          discard: true,
        });
      }
      return false as const;
    });
  }

  private findVisible(user: AuthenticatedUser, id: string): Effect.Effect<DataExport, AppError> {
    return Effect.gen(this, function* () {
      const row = yield* this.exports.get(id);
      const visible =
        row && (row.scope === DataExportScope.Server ? user.role === UserRole.Admin : row.user_id === user.id);
      if (!row || !visible) {
        return yield* Effect.fail(new NotFoundError({ message: 'Export not found' }));
      }
      return row;
    });
  }

  private deleteObjects(exportId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      for (;;) {
        // Deleting as we go, so the first page is always the next one.
        const page = yield* this.storageRepository.list(exportPrefix(exportId), undefined, 1000);
        yield* Effect.forEach(page.objects, (object) => this.storageRepository.delete(object.path), {
          concurrency: 8,
          discard: true,
        });
        // Without a cursor this page held everything, and one more listing would only confirm that.
        if (!page.cursor || page.objects.length === 0) {
          return;
        }
      }
    });
  }

  // An export can be deleted while a pass writes it, and what the pass writes after that is its own to remove.
  // Returns whether the export was gone.
  private deleteObjectsIfGone(exportId: string): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      // A query that fails ends the job here, so only an answer without a row counts as gone.
      if (yield* this.exports.get(exportId)) {
        return false;
      }
      yield* this.deleteObjects(exportId);
      return true;
    });
  }

  private deleteOrphanedObjects(): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const ids = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = yield* this.storageRepository.list('exports/', cursor, 1000);
        for (const object of page.objects) {
          const id = object.path.split('/', 2)[1];
          if (id) {
            ids.add(id);
          }
        }
        cursor = page.cursor;
      } while (cursor);
      let removed = 0;
      for (const id of ids) {
        if (yield* this.exports.get(id)) {
          continue;
        }

        yield* this.deleteObjects(id);
        removed += 1;
      }
      return removed;
    });
  }

  private toDto(row: DataExport): DataExportDto {
    const createdAt = toDate(row.created_at);
    return {
      id: row.id,
      scope: row.scope,
      status: row.status,
      partSize: Number(row.part_size_limit),
      progress: row.progress,
      parts:
        row.status === DataExportStatus.Ready
          ? row.parts.map((part) => ({
              index: part.index,
              name: exportPartName(row.scope, createdAt, part.index),
              size: part.size,
              sha256: part.sha256,
              files: part.files,
            }))
          : [],
      partsWritten: row.parts.length,
      error: row.error,
      createdAt: createdAt.toISOString(),
      completedAt: row.completed_at ? toDate(row.completed_at).toISOString() : null,
      expiresAt: toDate(row.expires_at).toISOString(),
    };
  }
}
