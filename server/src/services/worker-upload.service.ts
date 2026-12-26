import { Effect, Either } from 'effect';
import { ACTIVITY_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { inTransaction } from 'src/contracts/transaction.repository';
import {
  ActivityUploadDto,
  ActivityUploadFieldsDto,
  FitUploadResponseDto,
  TakeoutActivityMetadataDto,
  TakeoutArchiveCreateDto,
  TakeoutImportScanDto,
  TakeoutManualItemDto,
  TakeoutPhotoMetadataDto,
} from 'src/dtos/upload.dto';
import {
  ActivityType as ActivityTypeEnum,
  JobName,
  JobStatus,
  TakeoutImportItemKind,
  TakeoutImportItemTerminalStatus,
  type TakeoutSource,
} from 'src/enum';
import { BadRequestError, JobError, PayloadTooLargeError, type AppError } from 'src/errors';
import type { BegunTakeoutItem, QueuedTakeoutActivity, TakeoutActivityFile } from 'src/repositories/takeout.repository';
import {
  failUploadRequestOnError,
  findReplay,
  findUploadRequests,
  getUploadRequest,
  linkUploadRequest,
  queueUploadRequest,
  type ActivityUploadSubmission,
} from 'src/services/activity-upload-request';
import { activityParseJob, ActivityUploadService } from 'src/services/activity-upload.service';
import type { BaseServiceDeps } from 'src/services/base.service';
import { BaseService } from 'src/services/base.service';
import { TakeoutArchiveService } from 'src/services/takeout-archive.service';
import { describeTakeoutError, submitTakeoutItem, type UnpackedActivity } from 'src/services/takeout-item.service';
import type { TakeoutImportItem } from 'src/types';
import type { IActivityImageStage, JobOf } from 'src/types/jobs';
import type { UploadedFileData } from 'src/types/uploads';
import { letOthersRun } from 'src/utils/misc';
import { stageTakeoutPhoto } from 'src/utils/takeout-photo';

// How many activities of a batch are submitted at once when they go one by one.
const SINGLE_CONCURRENCY = 2;

type HashedActivity = { activity: UnpackedActivity; buffer: Buffer; file: TakeoutActivityFile };

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index === -1 ? '' : name.slice(index).toLowerCase();
};

export class WorkerUploadService extends BaseService {
  private readonly takeouts: TakeoutArchiveService;

  constructor(
    deps: BaseServiceDeps,
    private readonly activityUploads = new ActivityUploadService(deps.uploadRepository, deps.jobRepository),
  ) {
    super(deps);
    this.takeouts = new TakeoutArchiveService(deps, this);
  }

  private acceptActivityFile(
    file: UploadedFileData | undefined,
  ): Effect.Effect<{ buffer: Buffer; extension: string; originalName: string; byteSize: number }, AppError> {
    if (!file || !('buffer' in file) || !file.buffer) {
      return Effect.fail(new BadRequestError({ message: 'Missing file upload' }));
    }
    const extension = extensionOf(file.originalname);
    if (!ACTIVITY_FILE_EXTENSIONS.has(extension)) {
      return Effect.fail(new BadRequestError({ message: 'Only .fit, .tcx and .gpx files are accepted' }));
    }
    if (file.size > UPLOAD_LIMITS.activityFileBytes) {
      return Effect.fail(
        new PayloadTooLargeError({ message: `Activity file exceeds ${UPLOAD_LIMITS.activityFileBytes} bytes` }),
      );
    }
    return Effect.succeed({ buffer: file.buffer, extension, originalName: file.originalname, byteSize: file.size });
  }

  uploadActivity(
    file: UploadedFileData | undefined,
    userId: string,
    options: Partial<
      Pick<
        JobOf<JobName.ActivityUpload>,
        | 'activityName'
        | 'activityDescription'
        | 'activitySport'
        | 'activityTags'
        | 'takeoutImportId'
        | 'takeoutItemKey'
        | 'images'
      >
    > = {},
  ): Effect.Effect<FitUploadResponseDto, AppError> {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        const { buffer, extension, originalName, byteSize } = yield* this.acceptActivityFile(file);

        const storagePath = this.storageRepository.buildTemporaryPath(extension);
        yield* this.storageRepository.write(storagePath, buffer);
        yield* Effect.gen(this, function* () {
          const checksum = yield* this.cryptoRepository.sha256(buffer);
          yield* this.jobRepository.queue({
            name: JobName.ActivityUpload,
            data: {
              userId,
              originalName,
              storagePath,
              checksum,
              ...options,
            },
          });
        }).pipe(
          Effect.catchAllCause((cause) =>
            Effect.gen(this, function* () {
              yield* Effect.ignore(this.storageRepository.delete(storagePath));
              return yield* Effect.failCause(cause);
            }),
          ),
        );
        return { byteSize, queued: true };
      }),
    );
  }

  /**
  POST /upload/activity: record a request a client can poll, or return the earlier one with the same external id.
  */
  submitActivityUpload(
    file: UploadedFileData | undefined,
    userId: string,
    fields: ActivityUploadFieldsDto,
  ): Effect.Effect<ActivityUploadSubmission, AppError> {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        if (!file || !('buffer' in file) || !file.buffer) {
          return yield* Effect.fail(new BadRequestError({ message: 'Missing file upload' }));
        }
        const replayed = yield* findReplay({ uploads: this.uploadRepository }, userId, fields.externalId);
        if (replayed) {
          return replayed;
        }
        const { buffer, extension } = yield* this.acceptActivityFile(file);

        const storagePath = this.storageRepository.buildTemporaryPath(extension);
        yield* this.storageRepository.write(storagePath, buffer);
        const submission = yield* Effect.gen(this, function* () {
          const checksum = yield* this.cryptoRepository.sha256(buffer);
          return yield* queueUploadRequest(
            { uploads: this.uploadRepository, jobs: this.jobRepository, transactions: this.databaseRepository },
            userId,
            { originalName: file.originalname, byteSize: file.size, storagePath, checksum },
            fields,
          );
        }).pipe(Effect.onError(() => Effect.ignore(this.storageRepository.delete(storagePath))));
        if (!submission.created) {
          yield* Effect.ignore(this.storageRepository.delete(storagePath));
        }
        return submission;
      }),
    );
  }

  getActivityUpload(id: string, userId: string): Effect.Effect<ActivityUploadDto, AppError> {
    return getUploadRequest(this.uploadRepository, id, userId);
  }

  findActivityUploads(externalId: string, userId: string): Effect.Effect<ActivityUploadDto[], AppError> {
    return findUploadRequests(this.uploadRepository, externalId, userId);
  }

  createTakeoutImport(userId: string, source: TakeoutSource, archive: TakeoutArchiveCreateDto) {
    return this.takeouts.createImport(userId, source, archive);
  }

  receiveTakeoutChunk(importId: string, userId: string, source: TakeoutSource, offset: number, body: Uint8Array) {
    return this.takeouts.receiveChunk(importId, userId, source, offset, body);
  }

  listTakeoutImports(userId: string, source: TakeoutSource) {
    return this.takeouts.listImports(userId, source);
  }

  handleTakeoutArchiveExtract(job: JobOf<JobName.TakeoutArchiveExtract>) {
    return this.takeouts.handleArchiveExtract(job);
  }

  scanTakeoutImport(importId: string, userId: string, scan: TakeoutImportScanDto): Effect.Effect<string[], AppError> {
    return this.takeoutRepository.registerItems(
      importId,
      userId,
      scan.items.map(
        (item) =>
          ({
            itemKey: item.itemKey,
            kind: item.kind === 'activity' ? TakeoutImportItemKind.Activity : TakeoutImportItemKind.Manual,
            metadata: item,
          }) satisfies TakeoutImportItem,
      ),
    );
  }

  submitTakeoutPhoto(
    importId: string,
    userId: string,
    metadata: TakeoutPhotoMetadataDto,
    file: UploadedFileData | undefined,
  ): Effect.Effect<boolean, AppError> {
    return stageTakeoutPhoto(
      this.takeoutRepository,
      this.storageRepository,
      this.cryptoRepository,
      importId,
      userId,
      metadata,
      file,
    );
  }

  /**
  A takeout activity is registered as it is unpacked: the file goes straight to where it is kept and the parse job
  is queued with the upload's row. Uploads over HTTP are staged and registered by a job instead, so that the request
  answers quickly; unpacking already runs in a job.
  */
  submitTakeoutActivity(
    importId: string,
    userId: string,
    metadata: TakeoutActivityMetadataDto,
    file: UploadedFileData | undefined,
  ): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      // The file is checked and hashed before the item is begun, so that beginning it can also look for the same
      // bytes among the user's uploads. A file that is refused still fails its item, once that has begun.
      const accepted = yield* Effect.either(
        Effect.gen(this, function* () {
          const activity = yield* this.acceptActivityFile(file);
          return { ...activity, checksum: yield* this.cryptoRepository.sha256(activity.buffer) };
        }),
      );
      const submit = ({ images, existingUploadId }: BegunTakeoutItem) =>
        Effect.gen(this, function* () {
          const { buffer, checksum, extension, originalName } = yield* accepted;
          return yield* this.registerActivityFile(buffer, checksum, extension, {
            userId,
            originalName,
            activityName: metadata.name ?? undefined,
            activityDescription: metadata.description ?? undefined,
            activitySport: metadata.sport ?? undefined,
            activityTags: metadata.tags,
            takeoutImportId: importId,
            takeoutItemKey: metadata.itemKey,
            images,
            existingUploadId: existingUploadId ?? null,
          });
        });
      return yield* submitTakeoutItem(
        this.takeoutRepository,
        importId,
        userId,
        metadata.itemKey,
        TakeoutImportItemKind.Activity,
        submit,
        Either.isRight(accepted) ? accepted.right.checksum : undefined,
      );
    });
  }

  /**
  Registers a batch of unpacked activities with one transaction instead of several statements for each. Files the
  user already has go one at a time, as does a whole batch whose transaction failed, so that one item that cannot
  be recorded does not take the others with it. An item that fails is marked so and never fails the batch.
  */
  submitTakeoutActivities(
    importId: string,
    userId: string,
    activities: readonly UnpackedActivity[],
  ): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const singly = (some: readonly UnpackedActivity[]) =>
        Effect.forEach(
          some,
          ({ metadata, file }) =>
            Effect.catchAll(this.submitTakeoutActivity(importId, userId, metadata, file), (error) =>
              this.failTakeoutItem(importId, userId, metadata.itemKey, describeTakeoutError(error)),
            ),
          { concurrency: SINGLE_CONCURRENCY, discard: true },
        );
      const refused: UnpackedActivity[] = [];
      const hashed: HashedActivity[] = [];
      for (const activity of activities) {
        const accepted = yield* Effect.either(this.acceptActivityFile(activity.file));
        if (Either.isLeft(accepted)) {
          refused.push(activity);
          continue;
        }
        const { buffer, extension, originalName, byteSize } = accepted.right;
        const checksum = yield* this.cryptoRepository.sha256(buffer);
        const storagePath = this.storageRepository.buildPath(userId, checksum, extension);
        const { itemKey } = activity.metadata;
        hashed.push({ activity, buffer, file: { itemKey, checksum, originalName, byteSize, storagePath } });
      }
      const present = yield* this.uploadRepository.existingChecksums(
        hashed.map(({ file }) => file.checksum),
        userId,
      );
      const fresh = hashed.filter(({ file }) => !present.has(file.checksum));
      yield* singly([
        ...refused,
        ...hashed.filter(({ file }) => present.has(file.checksum)).map(({ activity }) => activity),
      ]);
      if (fresh.length === 0) {
        return;
      }
      const queued = yield* Effect.either(
        Effect.gen(this, function* () {
          for (const { file, buffer } of fresh) {
            yield* Effect.promise(letOthersRun);
            yield* this.storageRepository.write(file.storagePath, buffer);
          }
          return yield* this.queueActivityFiles(
            importId,
            userId,
            fresh.map(({ activity, file }) => ({ metadata: activity.metadata, file })),
          );
        }),
      );
      if (Either.isLeft(queued)) {
        this.logger.warn(
          `Takeout ${importId}: submitting ${fresh.length} activities one at a time: ${describeTakeoutError(queued.left)}`,
        );
        yield* singly(fresh.map(({ activity }) => activity));
        return;
      }
      yield* this.takeoutRepository.countQueuedFiles(importId, queued.right.length);
      // The user got these bytes from somewhere else since the batch looked, or the archive holds them twice.
      const submitted = new Map(fresh.map((entry) => [entry.file.itemKey, entry]));
      for (const { itemKey, images, uploadId } of queued.right) {
        const entry = submitted.get(itemKey);
        if (uploadId || !entry) {
          continue;
        }
        yield* Effect.catchAll(this.finishDuplicate(importId, userId, entry, images), (error) =>
          this.failTakeoutItem(importId, userId, itemKey, describeTakeoutError(error)),
        );
      }
    });
  }

  private queueActivityFiles(
    importId: string,
    userId: string,
    activities: readonly { metadata: TakeoutActivityMetadataDto; file: TakeoutActivityFile }[],
  ): Effect.Effect<QueuedTakeoutActivity[], AppError> {
    return inTransaction(this.databaseRepository, (transaction) =>
      Effect.gen(this, function* () {
        const queued = yield* this.takeoutRepository.queueActivityFiles(
          importId,
          userId,
          activities.map(({ file }) => file),
          transaction,
        );
        const metadataOf = new Map(activities.map(({ metadata }) => [metadata.itemKey, metadata]));
        const jobs = queued.flatMap(({ itemKey, images, uploadId }) => {
          const metadata = metadataOf.get(itemKey);
          return uploadId && metadata
            ? [
                activityParseJob(uploadId, {
                  activityName: metadata.name ?? undefined,
                  activityDescription: metadata.description ?? undefined,
                  activitySport: metadata.sport ?? undefined,
                  activityTags: metadata.tags,
                  takeoutImportId: importId,
                  takeoutItemKey: itemKey,
                  images,
                }),
              ]
            : [];
        });
        yield* this.jobRepository.queueAll(jobs, { transaction });
        return queued;
      }),
    );
  }

  private finishDuplicate(
    importId: string,
    userId: string,
    { activity: { metadata }, buffer, file }: HashedActivity,
    images: IActivityImageStage[],
  ): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const existing = yield* this.uploadRepository.getByChecksum(file.checksum, userId);
      if (!existing) {
        return yield* Effect.fail(new JobError({ message: 'The same file was deleted while it was being imported' }));
      }
      yield* this.handleExistingActivityUpload(existing.id, file.originalName, buffer, undefined, {
        activityName: metadata.name ?? undefined,
        activityDescription: metadata.description ?? undefined,
        activitySport: metadata.sport ?? undefined,
        activityTags: metadata.tags,
        images,
        takeoutImportId: importId,
        takeoutItemKey: file.itemKey,
      });
    });
  }

  submitTakeoutManual(importId: string, userId: string, item: TakeoutManualItemDto): Effect.Effect<boolean, AppError> {
    const submit = ({ images }: BegunTakeoutItem) =>
      this.jobRepository.queue({
        name: JobName.ActivityManualCreate,
        data: {
          id: crypto.randomUUID(),
          userId,
          sourceId: item.sourceId,
          activityName: item.name ?? undefined,
          activityDescription: item.description ?? undefined,
          activitySport: item.sport,
          activityTags: item.tags,
          startedAt: item.startedAt,
          elapsedTime: item.elapsedTime,
          movingTime: item.movingTime,
          distance: item.distance,
          elevationGain: item.elevationGain,
          elevationLoss: item.elevationLoss,
          avgSpeed: item.avgSpeed,
          maxSpeed: item.maxSpeed,
          avgHr: item.avgHr,
          maxHr: item.maxHr,
          calories: item.calories,
          takeoutImportId: importId,
          takeoutItemKey: item.itemKey,
          images,
        },
      });
    return submitTakeoutItem(
      this.takeoutRepository,
      importId,
      userId,
      item.itemKey,
      TakeoutImportItemKind.Manual,
      submit,
    );
  }

  finalizeTakeoutImport(importId: string, userId: string, extractionErrors: number) {
    return this.takeoutRepository.finalize(importId, userId, extractionErrors);
  }

  failTakeoutItem(importId: string, userId: string, itemKey: string, error: string): Effect.Effect<boolean, AppError> {
    this.logger.warn(`Takeout import ${importId} item ${itemKey} failed: ${error.slice(0, 1024)}`);
    return this.takeoutRepository.failItem(importId, userId, itemKey, error);
  }

  cancelTakeoutImport(importId: string, userId: string, source: TakeoutSource): Effect.Effect<boolean, AppError> {
    return this.takeouts.cancelImport(importId, userId, source);
  }

  getTakeoutImportStatus(id: string, userId: string, source: TakeoutSource) {
    return this.takeouts.getImport(id, userId, source);
  }

  handleActivityUpload(job: JobOf<JobName.ActivityUpload>): Effect.Effect<JobStatus, AppError> {
    return failUploadRequestOnError(this.uploadRepository, job.uploadRequestId, this.processActivityUpload(job));
  }

  private processActivityUpload({
    originalName,
    storagePath,
    checksum: expectedChecksum,
    activityName,
    activityDescription,
    activitySport,
    activityTags,
    userId,
    takeoutImportId,
    takeoutItemKey,
    images,
    uploadRequestId,
    source,
  }: JobOf<JobName.ActivityUpload>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      if (!userId) {
        return yield* Effect.fail(new JobError({ message: 'Activity upload job has no owner' }));
      }
      const extension = extensionOf(originalName);
      if (!ACTIVITY_FILE_EXTENSIONS.has(extension)) {
        return yield* Effect.fail(
          new JobError({ message: `Unsupported activity upload extension: ${extension || 'none'}` }),
        );
      }
      if (expectedChecksum) {
        const existing = yield* this.uploadRepository.getByChecksum(expectedChecksum, userId);
        if (existing) {
          return yield* this.handleExistingActivityUpload(existing.id, originalName, undefined, storagePath, {
            activityName,
            activityDescription,
            activitySport,
            activityTags,
            images,
            takeoutImportId,
            takeoutItemKey,
            uploadRequestId,
          });
        }
      }
      const buffer = yield* this.storageRepository.readLimited(storagePath, UPLOAD_LIMITS.activityFileBytes);
      const checksum = yield* this.cryptoRepository.sha256(buffer);
      if (expectedChecksum && checksum !== expectedChecksum) {
        return yield* Effect.fail(
          new JobError({ message: `Activity upload checksum mismatch: expected ${expectedChecksum}, got ${checksum}` }),
        );
      }

      return yield* this.registerActivityFile(buffer, checksum, extension, {
        userId,
        originalName,
        stagedPath: storagePath,
        activityName,
        activityDescription,
        activitySport,
        activityTags,
        takeoutImportId,
        takeoutItemKey,
        images,
        uploadRequestId,
        source,
      });
    });
  }

  /**
  Keep an activity file and queue its parsing, unless the user already has the same bytes. `stagedPath` is the
  temporary copy a request left, deleted once the file is registered. `existingUploadId` is the user's upload of the
  same bytes when the caller has already looked: `null` if there is none, left out if it has not looked.
  */
  private registerActivityFile(
    buffer: Buffer,
    checksum: string,
    extension: string,
    {
      userId,
      originalName,
      stagedPath,
      activityName,
      activityDescription,
      activitySport,
      activityTags,
      takeoutImportId,
      takeoutItemKey,
      images,
      uploadRequestId,
      source,
      existingUploadId,
    }: { userId: string; originalName: string; stagedPath?: string; existingUploadId?: string | null } & Pick<
      JobOf<JobName.ActivityUpload>,
      | 'activityName'
      | 'activityDescription'
      | 'activitySport'
      | 'activityTags'
      | 'takeoutImportId'
      | 'takeoutItemKey'
      | 'images'
      | 'uploadRequestId'
      | 'source'
    >,
  ): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const existingId =
        existingUploadId === undefined
          ? (yield* this.uploadRepository.getByChecksum(checksum, userId))?.id
          : existingUploadId;
      if (existingId) {
        return yield* this.handleExistingActivityUpload(existingId, originalName, buffer, stagedPath, {
          activityName,
          activityDescription,
          activitySport,
          activityTags,
          images,
          takeoutImportId,
          takeoutItemKey,
          uploadRequestId,
        });
      }

      const permanentStoragePath = this.storageRepository.buildPath(userId, checksum, extension);
      // The bytes are already in memory. Writing them directly avoids a second complete R2 read just to copy the
      // temporary object.
      yield* this.storageRepository.write(permanentStoragePath, buffer);

      const registration = yield* inTransaction(this.databaseRepository, (transaction) =>
        Effect.gen(this, function* () {
          const registered = yield* this.activityUploads.registerInTransaction(
            {
              // A request's own upload takes the request id, so a client's uploadId names both.
              ...(uploadRequestId && { id: uploadRequestId }),
              ...(source && { source }),
              checksum,
              original_name: originalName,
              byte_size: buffer.length,
              storage_path: permanentStoragePath,
              user_id: userId,
              activityName,
              activityDescription,
              activitySport,
              activityTags,
              takeoutImportId,
              takeoutItemKey,
              images,
            },
            transaction,
          );
          yield* linkUploadRequest(
            this.uploadRepository,
            uploadRequestId,
            registered.upload.id,
            registered.created,
            transaction,
          );
          return registered;
        }),
      );
      if (!registration.created && takeoutImportId && takeoutItemKey) {
        yield* this.takeoutRepository.completeItem(
          takeoutImportId,
          takeoutItemKey,
          TakeoutImportItemTerminalStatus.Duplicate,
        );
      }
      if (stagedPath) {
        yield* this.storageRepository.delete(stagedPath);
      }
      return registration.created ? JobStatus.Success : JobStatus.Skipped;
    });
  }

  /**
  Finish an activity file whose bytes the user already has. The bytes are in `buffer` or still at `stagedPath`.
  */
  private handleExistingActivityUpload(
    uploadId: string,
    originalName: string,
    buffer: Buffer | undefined,
    stagedPath: string | undefined,
    {
      uploadRequestId,
      activityName,
      activityDescription,
      activitySport,
      ...options
    }: Pick<
      JobOf<JobName.ActivityUpload>,
      | 'activityName'
      | 'activityDescription'
      | 'activitySport'
      | 'activityTags'
      | 'images'
      | 'takeoutImportId'
      | 'takeoutItemKey'
      | 'uploadRequestId'
    >,
  ): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const { activityTags, images, takeoutImportId, takeoutItemKey } = options;
      const activity = yield* this.activityRepository.getByUploadId(uploadId);
      const retried =
        !activity &&
        (yield* this.activityUploads.retryFailed(
          this.databaseRepository,
          uploadId,
          uploadRequestId,
          (path) =>
            buffer
              ? this.storageRepository.write(path, buffer)
              : stagedPath
                ? this.storageRepository.copy(stagedPath, path)
                : Effect.void,
          { activityName, activityDescription, activitySport, activityTags, takeoutImportId, images },
        ));
      if (!retried) {
        yield* linkUploadRequest(this.uploadRepository, uploadRequestId, uploadId, false);
      }
      if (activity) {
        yield* this.eventRepository.emit(
          'ActivityUploadSkipped',
          { id: activity.id, name: activity.name, sport: activity.sport as ActivityTypeEnum },
          originalName,
        );
      }
      if (!retried && images?.length) {
        yield* this.jobRepository.queue({
          name: JobName.ActivityParse,
          data: { id: uploadId, ...options },
        });
      }
      if (takeoutImportId && takeoutItemKey) {
        yield* this.takeoutRepository.completeItem(
          takeoutImportId,
          takeoutItemKey,
          TakeoutImportItemTerminalStatus.Duplicate,
        );
      }
      if (stagedPath) {
        yield* this.storageRepository.delete(stagedPath);
      }
      return retried ? JobStatus.Success : JobStatus.Skipped;
    });
  }
}
