import type { FileEntry, ZipReader } from '@zip.js/zip.js';
import { Effect } from 'effect';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TakeoutArchiveCreateDto, TakeoutImportStatusDto } from 'src/dtos/upload.dto';
import { fromPromise } from 'src/effect';
import { ImportProgressStatus, JobName, JobStatus, type TakeoutSource } from 'src/enum';
import { type AppError, BadRequestError, ConflictError, NotFoundError, PayloadTooLargeError } from 'src/errors';
import type { StoredTakeoutArchive } from 'src/repositories/takeout.repository';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import { type UnpackedActivity, describeTakeoutError } from 'src/services/takeout-item.service';
import type { UploadService } from 'src/services/upload.service';
import { deleteTakeoutArchive, takeoutChunkPath } from 'src/takeout/archive-storage';
import { readStrengthTakeout } from 'src/takeout/kondis-archive';
import { type ScannedArchive, scanArchive } from 'src/takeout/scan';
import {
  ChunkedArchiveReader,
  IMAGE_TYPES,
  TAKEOUT_LIMITS,
  type TakeoutItem,
  extension,
  openArchive,
  readActivity,
  readEntry,
  streamEntry,
} from 'src/takeout/strava-archive';
import type { ImportProgress } from 'src/types';
import type { JobOf } from 'src/types/jobs';
import { letOthersRun } from 'src/utils/misc';
import { sha256Stream } from 'src/utils/streams';

/**
The upload service's takeout item intake, which the extraction job feeds one activity at a time.
*/
export type TakeoutItemIntake = Pick<
  UploadService,
  | 'scanTakeoutImport'
  | 'submitTakeoutPhoto'
  | 'submitTakeoutActivities'
  | 'submitTakeoutManual'
  | 'finalizeTakeoutImport'
  | 'failTakeoutItem'
>;

const IMPORT_LIST_LIMIT = 10;
const FINISHED: ReadonlySet<ImportProgressStatus> = new Set([
  ImportProgressStatus.Cancelled,
  ImportProgressStatus.Failed,
  ImportProgressStatus.Completed,
]);
// One extraction run stops unpacking after this long and queues the next pass. A long run holds up its queue, and with
// it everyone's uploads: workerd stops starting jobs there after a while, until the run is over.
const EXTRACTION_PASS_MS = 2 * 60 * 1000;
// It stops sooner when another job of its queue has waited this long, such as the upload of a single activity. With as
// many imports as the queue has slots, that would otherwise wait for minutes. The next pass is queued behind it, so
// neither can hold up the other for good.
const MAKE_WAY_AFTER_SECONDS = 1;
// Activities are unpacked and registered in batches of at most this many files, and of this many bytes as they lie
// in the archive: a batch is in memory until it is stored.
const BATCH_ITEMS = 16;
const BATCH_BYTES = 8 * 1024 * 1024;
// How many batches one run works on at a time. While one waits for the database, the other is unpacked. The files of a
// batch are unpacked one after another: the process has one thread, which also answers requests, and more at once
// would hold those up without unpacking anything sooner.
const BATCH_CONCURRENCY = 2;
// An upload nobody continues for this long is given up and its chunks deleted.
export const TAKEOUT_UPLOAD_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const STALE_UPLOAD_MESSAGE = 'The upload was not finished within three days. Upload the takeout again.';

export const toTakeoutImportStatus = (
  progress: ImportProgress,
  failures: TakeoutImportStatusDto['failures'] = [],
): TakeoutImportStatusDto => ({
  importId: progress.importId,
  status: progress.status,
  archive: progress.archive && {
    name: progress.archive.name,
    size: progress.archive.size,
    received: progress.archive.received,
    chunkSize: progress.archive.chunkSize,
  },
  total: progress.total,
  uploaded: progress.uploaded,
  processed: progress.processed,
  failed: progress.failed,
  duplicates: progress.duplicates,
  error: progress.error,
  failures,
  createdAt: progress.createdAt.toISOString(),
  updatedAt: progress.updatedAt.toISOString(),
});

/**
Takeouts, from Strava or from Kondis, sent as one archive in chunks: receiving the chunks, unpacking the archive in a job, and deleting
the chunks once nothing needs them.
*/
export class TakeoutArchiveService extends BaseService {
  // The Promise view of storage, for the chunk write that runs inside the repository's transaction.
  private readonly rawStorage: StorageRepository;

  private readonly videoProcessing: boolean;

  constructor(
    deps: BaseServiceDeps,
    private readonly intake?: TakeoutItemIntake,
  ) {
    super(deps);
    this.rawStorage = deps.storageRepository;
    this.videoProcessing = deps.videoProcessing ?? false;
  }

  createImport(
    userId: string,
    source: TakeoutSource,
    archive: TakeoutArchiveCreateDto,
  ): Effect.Effect<TakeoutImportStatusDto, AppError> {
    return Effect.gen(this, function* () {
      if (archive.size > UPLOAD_LIMITS.takeoutArchiveBytes) {
        return yield* Effect.fail(
          new PayloadTooLargeError({
            message: `The takeout is larger than ${Math.round(UPLOAD_LIMITS.takeoutArchiveBytes / 1024 ** 3)} GB`,
          }),
        );
      }
      const importId = crypto.randomUUID();
      const abandoned = yield* this.takeoutRepository.createArchive(importId, userId, source, {
        name: archive.name,
        size: archive.size,
        chunkSize: UPLOAD_LIMITS.takeoutChunkBytes,
      });
      yield* this.deleteArchives(abandoned);
      return yield* this.getImport(importId, userId, source);
    });
  }

  /**
  Store the chunk at `offset`. A chunk the server already has is answered with the current state, so a client that
  lost a response can send it again.
  */
  receiveChunk(
    importId: string,
    userId: string,
    source: TakeoutSource,
    offset: number,
    body: Uint8Array,
  ): Effect.Effect<TakeoutImportStatusDto, AppError> {
    return Effect.gen(this, function* () {
      const current = yield* this.requireImport(importId, userId, source);
      const archive = current.archive;
      if (!archive) {
        return yield* Effect.fail(new ConflictError({ message: 'This import does not take an archive' }));
      }
      if (offset % archive.chunkSize !== 0) {
        return yield* Effect.fail(new BadRequestError({ message: 'The offset must be a multiple of the chunk size' }));
      }
      const expected = Math.min(archive.chunkSize, archive.size - offset);
      if (offset < archive.size && offset >= archive.received && body.length !== expected) {
        return yield* Effect.fail(
          new BadRequestError({ message: `The chunk at ${offset} must be ${expected} bytes, not ${body.length}` }),
        );
      }
      const path = takeoutChunkPath(importId, offset / archive.chunkSize);
      const result = yield* this.takeoutRepository.receiveChunk(importId, userId, offset, body.length, () =>
        this.rawStorage.write(path, Buffer.from(body.buffer, body.byteOffset, body.byteLength)),
      );
      switch (result.outcome) {
        case 'missing': {
          return yield* Effect.fail(new NotFoundError({ message: 'Takeout import not found' }));
        }
        case 'conflict': {
          return yield* Effect.fail(
            new ConflictError({
              message:
                result.progress.status === ImportProgressStatus.Receiving
                  ? `The next chunk starts at ${result.progress.archive?.received ?? 0}`
                  : 'This import no longer accepts chunks',
            }),
          );
        }
        case 'replayed': {
          return toTakeoutImportStatus(result.progress);
        }
        case 'stored': {
          if (result.complete) {
            this.logger.log(`Takeout ${importId} received (${archive.size} bytes); unpacking`);
            yield* this.jobRepository
              .queue({ name: JobName.TakeoutArchiveExtract, data: { importId, userId, pass: 0 } })
              .pipe(
                Effect.tapError((error) =>
                  this.takeoutRepository.fail(
                    importId,
                    `Could not start unpacking the takeout: ${describeTakeoutError(error)}`,
                  ),
                ),
              );
          }
          return toTakeoutImportStatus(result.progress);
        }
      }
    });
  }

  listImports(userId: string, source: TakeoutSource): Effect.Effect<{ imports: TakeoutImportStatusDto[] }, AppError> {
    return Effect.gen(this, function* () {
      const imports = yield* this.takeoutRepository.list(userId, source, IMPORT_LIST_LIMIT);
      return {
        imports: yield* Effect.forEach(imports, (progress) => this.withFailures(progress, userId)),
      };
    });
  }

  getImport(importId: string, userId: string, source: TakeoutSource): Effect.Effect<TakeoutImportStatusDto, AppError> {
    return Effect.gen(this, function* () {
      return yield* this.withFailures(yield* this.requireImport(importId, userId, source), userId);
    });
  }

  /**
  Stop an import. An upload's chunks are deleted now; a running extraction notices, stops and deletes them itself.
  */
  cancelImport(importId: string, userId: string, source: TakeoutSource): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      const current = yield* this.takeoutRepository.get(importId, userId);
      if (!current || current.source !== source || !(yield* this.takeoutRepository.cancel(importId, userId))) {
        return false;
      }
      if (current.status === ImportProgressStatus.Receiving && current.archive?.stored) {
        yield* this.deleteArchives([{ importId, size: current.archive.size, chunkSize: current.archive.chunkSize }]);
      }
      return true;
    });
  }

  /**
  Delete the chunks of finished imports and give up on uploads abandoned for days.
  */
  releaseArchives(now = new Date()): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const archives = yield* this.takeoutRepository.releaseArchives(
        new Date(now.getTime() - TAKEOUT_UPLOAD_RETENTION_MS),
        STALE_UPLOAD_MESSAGE,
      );
      yield* this.deleteArchives(archives);
      return archives.length;
    });
  }

  /**
  Unpack a received takeout: read its manifests, then submit each activity with its photos for import. One run
  works for a few minutes, or less when another job waits for its slot, and queues the next pass; the import's item
  states make every pass resume where the previous one stopped.
  */
  handleArchiveExtract({ importId, userId, pass }: JobOf<JobName.TakeoutArchiveExtract>) {
    return Effect.gen(this, function* () {
      const intake = this.intake;
      if (!intake) {
        return yield* Effect.die(new Error('Takeout extraction needs the upload service'));
      }
      const progress = yield* this.takeoutRepository.get(importId, userId);
      const archive = progress?.archive;
      if (!progress || !archive) {
        return JobStatus.Skipped;
      }
      const stored = { importId, size: archive.size, chunkSize: archive.chunkSize };
      if (FINISHED.has(progress.status)) {
        yield* this.deleteArchives([stored]);
        return JobStatus.Skipped;
      }
      if (progress.status === ImportProgressStatus.Receiving || !archive.stored) {
        return JobStatus.Skipped;
      }

      const zip = openArchive(
        new ChunkedArchiveReader(archive.size, archive.chunkSize, (index, start, length) =>
          this.rawStorage.readRange(takeoutChunkPath(importId, index), start, length),
        ),
      );
      return yield* this.extract(intake, zip, progress.source, importId, userId, pass, stored).pipe(
        Effect.ensuring(Effect.promise(() => zip.close().catch(() => null))),
      );
    });
  }

  private extract(
    intake: TakeoutItemIntake,
    zip: ZipReader<unknown>,
    source: TakeoutSource,
    importId: string,
    userId: string,
    pass: number,
    stored: StoredTakeoutArchive,
  ): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const startedAt = Date.now();
      const scanned = yield* Effect.either(fromPromise(() => scanArchive(zip, source)));
      if (scanned._tag === 'Left') {
        const message = describeTakeoutError(scanned.left);
        this.logger.warn(`Takeout ${importId} could not be read: ${message}`);
        yield* this.takeoutRepository.fail(importId, message);
        yield* this.deleteArchives([stored]);
        return JobStatus.Failed;
      }
      const takeout = scanned.right;
      const pending = new Set(
        yield* intake.scanTakeoutImport(importId, userId, { items: takeout.items.map((item) => itemMetadata(item)) }),
      );
      if (pass === 0) {
        yield* Effect.catchAll(this.importProfile(takeout, userId), (error) =>
          Effect.sync(() =>
            this.logger.warn(`Takeout ${importId}: profile not imported: ${describeTakeoutError(error)}`),
          ),
        );
        yield* Effect.catchAll(this.stageStrength(takeout, userId), (error) =>
          Effect.sync(() =>
            this.logger.warn(`Takeout ${importId}: strength not imported: ${describeTakeoutError(error)}`),
          ),
        );
      }
      const batches = planBatches(
        takeout.items.filter((item) => pending.has(item.itemKey)),
        takeout.entries,
      );
      // Counted from here, as every pass scans the archive again: were that counted in, a pass whose scan takes longer
      // would unpack nothing, and so would every pass after it.
      const scannedAt = Date.now();
      const deadline = scannedAt + EXTRACTION_PASS_MS;
      // A pass unpacks for at least as long as it scanned. So an import gets on, however many other jobs come.
      const mayMakeWayAt = scannedAt + (scannedAt - startedAt);
      const run: { next: number; halt?: 'stopped' | 'next-pass' } = { next: 0 };
      const unpack = Effect.gen(this, function* () {
        while (!run.halt && run.next < batches.length) {
          const index = run.next;
          run.next += 1;
          if (index > 0 && (yield* this.stopped(importId, userId))) {
            run.halt ??= 'stopped';
            return;
          }
          const now = Date.now();
          if (now > deadline || (index > 0 && now >= mayMakeWayAt && (yield* this.holdsUpOthers()))) {
            run.halt ??= 'next-pass';
            return;
          }
          yield* this.submitBatch(intake, takeout, importId, userId, batches[index]);
        }
      });
      yield* Effect.all(
        Array.from({ length: Math.min(BATCH_CONCURRENCY, batches.length) }, () => unpack),
        { concurrency: 'unbounded', discard: true },
      );
      if (run.halt === 'next-pass') {
        yield* this.jobRepository.queue({
          name: JobName.TakeoutArchiveExtract,
          data: { importId, userId, pass: pass + 1 },
        });
        return JobStatus.Success;
      }

      if (run.halt === 'stopped' || (yield* this.stopped(importId, userId))) {
        yield* this.deleteArchives([stored]);
        return JobStatus.Skipped;
      }
      yield* intake.finalizeTakeoutImport(importId, userId, takeout.extractionErrors);
      yield* this.deleteArchives([stored]);
      this.logger.log(`Takeout ${importId} unpacked: ${takeout.items.length} activities over ${pass + 1} pass(es)`);
      return JobStatus.Success;
    });
  }

  private submitBatch(
    intake: TakeoutItemIntake,
    takeout: ScannedArchive,
    importId: string,
    userId: string,
    batch: readonly TakeoutItem[],
  ): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const unpacked = yield* Effect.forEach(batch, (item) =>
        Effect.catchAll(this.unpack(intake, takeout, importId, userId, item), (error) =>
          Effect.as(
            intake.failTakeoutItem(importId, userId, item.itemKey, describeTakeoutError(error) || 'Unknown error'),
            undefined,
          ),
        ),
      );
      const activities = unpacked.filter((activity) => activity !== undefined);
      if (activities.length > 0) {
        yield* intake.submitTakeoutActivities(importId, userId, activities);
      }
    });
  }

  /**
  Stages an item's photos and unpacks its file. A manual activity has no file and is submitted right here; it and an
  item that is no longer taken give nothing.
  */
  private unpack(
    intake: TakeoutItemIntake,
    takeout: ScannedArchive,
    importId: string,
    userId: string,
    item: TakeoutItem,
  ): Effect.Effect<UnpackedActivity | undefined, AppError> {
    return Effect.gen(this, function* () {
      for (const photo of item.photos) {
        const entry = takeout.entries.get(photo.entryName);
        if (!entry) {
          return yield* Effect.fail(new BadRequestError({ message: `Photo ${photo.entryName} is missing` }));
        }
        if (photo.kind === 'video') {
          // A server without a video processor leaves the videos out.
          if (this.videoProcessing && !(yield* this.stageVideo(importId, userId, item, photo, entry))) {
            return;
          }
          continue;
        }
        yield* Effect.promise(letOthersRun);
        const bytes = yield* fromPromise(() => readEntry(entry, TAKEOUT_LIMITS.imageBytes));
        const accepted = yield* intake.submitTakeoutPhoto(
          importId,
          userId,
          { itemKey: item.itemKey, photoKey: photo.entryName, caption: photo.caption, sortOrder: photo.sortOrder },
          { originalname: photo.entryName.split('/').at(-1)!, size: bytes.length, buffer: toBuffer(bytes) },
        );
        if (!accepted) {
          return;
        }
      }
      if (item.kind === 'manual') {
        yield* intake.submitTakeoutManual(
          importId,
          userId,
          itemMetadata(item) as Parameters<TakeoutItemIntake['submitTakeoutManual']>[2],
        );
        return;
      }
      const entry = takeout.entries.get(item.entryName);
      if (!entry) {
        return yield* Effect.fail(new BadRequestError({ message: 'The activity file is missing from the archive' }));
      }
      yield* Effect.promise(letOthersRun);
      const bytes = yield* fromPromise(() => readActivity(item, entry));
      return {
        metadata: itemMetadata(item) as UnpackedActivity['metadata'],
        file: { originalname: item.originalName, size: bytes.length, buffer: toBuffer(bytes) },
      };
    });
  }

  // The name in profile.csv and the profile picture, as the user had them on Strava.
  private importProfile(takeout: ScannedArchive, userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const { firstName, lastName, avatar } = takeout.profile;
      if (firstName && lastName) {
        yield* this.userRepository.updateProfile(userId, {
          firstName: firstName.slice(0, 100),
          lastName: lastName.slice(0, 100),
        });
      }
      if (avatar) {
        yield* this.stageAvatar(avatar, userId);
      }
    });
  }

  /**
  A Kondis takeout's strength training goes to its own job, which rebuilds the workouts with every set. The files are
  staged together, as the job's data could not hold them.
  */
  private stageStrength(takeout: ScannedArchive, userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const strength = takeout.strength;
      if (!strength || Object.keys(strength).length === 0) {
        return;
      }
      const staged = yield* fromPromise(() => readStrengthTakeout(strength));
      const storagePath = this.storageRepository.buildTemporaryPath('.json');
      yield* this.storageRepository.write(storagePath, Buffer.from(JSON.stringify(staged)));
      yield* this.jobRepository.queue({ name: JobName.StrengthTakeoutImport, data: { userId, storagePath } });
    });
  }

  /**
  Streams a video out of the archive into storage and stages it with the activity's photos. Returns false when the
  item no longer takes it, as for a cancelled import.
  */
  private stageVideo(
    importId: string,
    userId: string,
    item: TakeoutItem,
    video: TakeoutItem['photos'][number],
    entry: FileEntry,
  ): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      const name = video.entryName.split('/').at(-1)!;
      const storagePath = this.storageRepository.buildTemporaryPath(extension(name));
      const hash = sha256Stream();
      const size = entry.uncompressedSize;
      yield* this.storageRepository.writeStream(
        storagePath,
        streamEntry(entry, TAKEOUT_LIMITS.videoBytes).pipeThrough(hash.stream),
        size,
      );
      const accepted = yield* this.takeoutRepository
        .stagePhoto(importId, userId, item.itemKey, {
          photoKey: video.entryName,
          originalName: name,
          storagePath,
          checksum: hash.digest(),
          caption: video.caption,
          sortOrder: video.sortOrder,
          kind: 'video',
          size,
        })
        .pipe(Effect.onError(() => Effect.ignore(this.storageRepository.delete(storagePath))));
      if (!accepted) {
        yield* Effect.ignore(this.storageRepository.delete(storagePath));
      }
      return accepted;
    });
  }

  private stageAvatar(avatar: FileEntry, userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      if (!IMAGE_TYPES[extension(avatar.filename)]) {
        return;
      }
      const bytes = yield* fromPromise(() => readEntry(avatar, TAKEOUT_LIMITS.avatarBytes));
      const storagePath = this.storageRepository.buildTemporaryPath(extension(avatar.filename));
      yield* this.storageRepository.write(storagePath, toBuffer(bytes));
      yield* this.jobRepository.queue({ name: JobName.UserAvatarUpload, data: { userId, storagePath } });
    });
  }

  private holdsUpOthers() {
    return this.jobRepository.holdsUpOthers(JobName.TakeoutArchiveExtract, MAKE_WAY_AFTER_SECONDS);
  }

  private stopped(importId: string, userId: string) {
    return this.takeoutRepository
      .get(importId, userId)
      .pipe(
        Effect.map(
          (progress) =>
            !progress ||
            progress.status === ImportProgressStatus.Cancelled ||
            progress.status === ImportProgressStatus.Failed,
        ),
      );
  }

  // An import of another source is not found, so each source's endpoints only reach their own imports.
  private requireImport(importId: string, userId: string, source: TakeoutSource) {
    return Effect.flatMap(this.takeoutRepository.get(importId, userId), (progress) =>
      progress?.source === source
        ? Effect.succeed(progress)
        : Effect.fail(new NotFoundError({ message: 'Takeout import not found' })),
    );
  }

  private withFailures(progress: ImportProgress, userId: string) {
    return Effect.map(
      progress.failed > 0 ? this.takeoutRepository.listFailures(progress.importId, userId) : Effect.succeed([]),
      (failures) => toTakeoutImportStatus(progress, failures),
    );
  }

  private deleteArchives(archives: readonly StoredTakeoutArchive[]) {
    return Effect.forEach(
      archives,
      (archive) =>
        Effect.gen(this, function* () {
          yield* deleteTakeoutArchive(this.storageRepository, archive);
          yield* this.takeoutRepository.markArchiveDeleted(archive.importId);
        }),
      { discard: true },
    );
  }
}

const toBuffer = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
Splits the items into batches. Manual activities come first: they are quick, and their count shows progress straight
away. The files follow in the order they lie in the archive, so that reading ahead serves the next ones too.
*/
const planBatches = (items: readonly TakeoutItem[], entries: ReadonlyMap<string, FileEntry>): TakeoutItem[][] => {
  const position = (item: TakeoutItem) => (item.kind === 'activity' && entries.get(item.entryName)?.offset) || 0;
  const ordered = [
    ...items.filter((item) => item.kind === 'manual'),
    ...items.filter((item) => item.kind === 'activity').toSorted((a, b) => position(a) - position(b)),
  ];
  const batches: TakeoutItem[][] = [];
  let bytes = 0;
  for (const item of ordered) {
    const names = [...item.photos.map(({ entryName }) => entryName), ...('entryName' in item ? [item.entryName] : [])];
    const size = names.reduce((total, name) => total + (entries.get(name)?.uncompressedSize ?? 0), 0);
    const batch = batches.at(-1);
    if (batch && batch.length < BATCH_ITEMS && bytes + size <= BATCH_BYTES) {
      batch.push(item);
      bytes += size;
    } else {
      batches.push([item]);
      bytes = size;
    }
  }
  return batches;
};

// What the upload service records for an item: everything but where its files are inside the archive.
const itemMetadata = (item: TakeoutItem) => {
  if (item.kind === 'manual') {
    const { photos: _photos, ...metadata } = item;
    return metadata;
  }
  const { photos: _photos, entryName: _entryName, gzip: _gzip, ...metadata } = item;
  return metadata;
};
