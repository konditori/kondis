import { Effect } from 'effect';
import { extname } from 'node:path';
import type { StorageRepository } from 'src/contracts/storage.repository';
import { inTransaction } from 'src/contracts/transaction.repository';
import { fromPromise } from 'src/effect';

import { ACTIVITY_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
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
import type { BegunTakeoutItem } from 'src/repositories/takeout.repository';
import {
  failUploadRequestOnError,
  findReplay,
  findUploadRequests,
  getUploadRequest,
  linkUploadRequest,
  queueUploadRequest,
  type ActivityUploadSubmission,
} from 'src/services/activity-upload-request';
import { ActivityUploadService } from 'src/services/activity-upload.service';
import type { BaseServiceDeps } from 'src/services/base.service';
import { BaseService } from 'src/services/base.service';
import { TakeoutArchiveService } from 'src/services/takeout-archive.service';
import { describeTakeoutError, submitTakeoutItem, type UnpackedActivity } from 'src/services/takeout-item.service';
import type { TakeoutImportItem } from 'src/types';
import { JobOf } from 'src/types/jobs';
import { UploadedFileData } from 'src/types/uploads';
import { stageTakeoutPhoto } from 'src/utils/takeout-photo';

export class UploadService extends BaseService {
  /**
  Optional local-file operations of the Node storage, which the Effect view does not expose.
  */
  private readonly localFiles: Pick<StorageRepository, 'importFile' | 'deleteExternal'>;
  private readonly takeouts: TakeoutArchiveService;

  constructor(
    deps: BaseServiceDeps,
    private readonly activityUploads = new ActivityUploadService(deps.uploadRepository, deps.jobRepository),
  ) {
    super(deps);
    this.localFiles = deps.storageRepository;
    this.takeouts = new TakeoutArchiveService(deps, this);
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
    return Effect.gen(this, function* () {
      const accepted = yield* this.acceptActivityFile(file);
      yield* this.queueActivityUpload(accepted, userId, options);
      return { byteSize: accepted.size, queued: true };
    });
  }

  /**
  POST /upload/activity: record a request a client can poll, or return the earlier one with the same external id.
  */
  submitActivityUpload(
    file: UploadedFileData | undefined,
    userId: string,
    fields: ActivityUploadFieldsDto,
  ): Effect.Effect<ActivityUploadSubmission, AppError> {
    return Effect.gen(this, function* () {
      if (!file) {
        return yield* Effect.fail(new BadRequestError({ message: 'Missing file upload' }));
      }
      const replayed = yield* findReplay({ uploads: this.uploadRepository }, userId, fields.externalId);
      if (replayed) {
        yield* this.discardUploadedFile(file);
        return replayed;
      }
      const accepted = yield* this.acceptActivityFile(file);
      const storagePath = this.storageRepository.buildTemporaryPath(extname(accepted.originalname).toLowerCase());
      yield* this.stageUploadedFile(accepted, storagePath);
      const submission = yield* Effect.gen(this, function* () {
        const checksum = accepted.buffer ? yield* this.cryptoRepository.sha256(accepted.buffer) : undefined;
        return yield* queueUploadRequest(
          { uploads: this.uploadRepository, jobs: this.jobRepository, transactions: this.databaseRepository },
          userId,
          { originalName: accepted.originalname, byteSize: accepted.size, storagePath, checksum },
          fields,
        );
      }).pipe(Effect.onError(() => Effect.ignore(this.storageRepository.delete(storagePath))));
      if (!submission.created) {
        yield* Effect.ignore(this.storageRepository.delete(storagePath));
      }
      return submission;
    });
  }

  getActivityUpload(id: string, userId: string): Effect.Effect<ActivityUploadDto, AppError> {
    return getUploadRequest(this.uploadRepository, id, userId);
  }

  findActivityUploads(externalId: string, userId: string): Effect.Effect<ActivityUploadDto[], AppError> {
    return findUploadRequests(this.uploadRepository, externalId, userId);
  }

  private acceptActivityFile(file: UploadedFileData | undefined): Effect.Effect<UploadedFileData, AppError> {
    return Effect.gen(this, function* () {
      if (!file) {
        return yield* Effect.fail(new BadRequestError({ message: 'Missing file upload' }));
      }

      const extension = extname(file.originalname).toLowerCase();
      if (!ACTIVITY_FILE_EXTENSIONS.has(extension)) {
        yield* this.discardUploadedFile(file);
        return yield* Effect.fail(new BadRequestError({ message: 'Only .fit, .tcx and .gpx files are accepted' }));
      }
      if (file.size > UPLOAD_LIMITS.activityFileBytes) {
        yield* this.discardUploadedFile(file);
        return yield* Effect.fail(
          new PayloadTooLargeError({ message: `Activity file exceeds ${UPLOAD_LIMITS.activityFileBytes} bytes` }),
        );
      }
      return file;
    });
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

  submitTakeoutActivity(
    importId: string,
    userId: string,
    metadata: TakeoutActivityMetadataDto,
    file: UploadedFileData | undefined,
  ): Effect.Effect<boolean, AppError> {
    const submit = ({ images }: BegunTakeoutItem) =>
      this.uploadActivity(file, userId, {
        activityName: metadata.name ?? undefined,
        activityDescription: metadata.description ?? undefined,
        activitySport: metadata.sport ?? undefined,
        activityTags: metadata.tags,
        takeoutImportId: importId,
        takeoutItemKey: metadata.itemKey,
        images,
      });
    return submitTakeoutItem(
      this.takeoutRepository,
      importId,
      userId,
      metadata.itemKey,
      TakeoutImportItemKind.Activity,
      submit,
    ).pipe(Effect.tap((accepted) => (accepted || !file ? Effect.void : this.discardUploadedFile(file))));
  }

  submitTakeoutActivities(
    importId: string,
    userId: string,
    activities: readonly UnpackedActivity[],
  ): Effect.Effect<void, AppError> {
    return Effect.forEach(
      activities,
      ({ metadata, file }) =>
        Effect.catchAll(this.submitTakeoutActivity(importId, userId, metadata, file), (error) =>
          this.failTakeoutItem(importId, userId, metadata.itemKey, describeTakeoutError(error)),
        ),
      { discard: true },
    );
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

  cancelTakeoutImport(importId: string, userId: string, source: TakeoutSource): Effect.Effect<boolean, AppError> {
    return this.takeouts.cancelImport(importId, userId, source);
  }

  failTakeoutItem(importId: string, userId: string, itemKey: string, error: string): Effect.Effect<boolean, AppError> {
    this.logger.warn(`Takeout import ${importId} item ${itemKey} failed: ${error.slice(0, 1024)}`);
    return this.takeoutRepository.failItem(importId, userId, itemKey, error);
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
      const extension = extname(originalName).toLowerCase();
      if (!ACTIVITY_FILE_EXTENSIONS.has(extension)) {
        return yield* Effect.fail(
          new JobError({ message: `Unsupported activity upload extension: ${extension || 'none'}` }),
        );
      }

      const buffer = yield* this.storageRepository.readLimited(storagePath, UPLOAD_LIMITS.activityFileBytes);
      const byteSize = buffer.length;
      const checksum = yield* this.cryptoRepository.sha256(buffer);
      if (expectedChecksum && checksum !== expectedChecksum) {
        return yield* Effect.fail(
          new JobError({ message: `Activity upload checksum mismatch: expected ${expectedChecksum}, got ${checksum}` }),
        );
      }

      const existing = yield* this.uploadRepository.getByChecksum(checksum, userId);
      if (existing) {
        this.logger.log(`Upload ${checksum} already exists as ${existing.id}`);
        const activity = yield* this.activityRepository.getByUploadId(existing.id);
        const retried =
          !activity &&
          (yield* this.activityUploads.retryFailed(
            this.databaseRepository,
            existing.id,
            uploadRequestId,
            (path) => this.storageRepository.copy(storagePath, path),
            { activityName, activityDescription, activitySport, activityTags, takeoutImportId, images },
          ));
        if (!retried) {
          yield* linkUploadRequest(this.uploadRepository, uploadRequestId, existing.id, false);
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
            data: { id: existing.id, images, takeoutImportId, takeoutItemKey, activityTags },
          });
        }
        if (takeoutImportId && takeoutItemKey) {
          yield* this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Duplicate,
          );
        }
        return retried ? JobStatus.Success : JobStatus.Skipped;
      }

      const permanentStoragePath = this.storageRepository.buildPath(userId, checksum, extension);
      yield* this.storageRepository.copy(storagePath, permanentStoragePath);

      const registration = yield* inTransaction(this.databaseRepository, (transaction) =>
        Effect.gen(this, function* () {
          const registered = yield* this.activityUploads.registerInTransaction(
            {
              // A request's own upload takes the request id, so a client's uploadId names both.
              ...(uploadRequestId && { id: uploadRequestId }),
              ...(source && { source }),
              checksum,
              original_name: originalName,
              byte_size: byteSize,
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
      if (!registration.created) {
        if (takeoutImportId && takeoutItemKey) {
          yield* this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Duplicate,
          );
        }
        return JobStatus.Skipped;
      }

      return JobStatus.Success;
    });
  }

  private queueActivityUpload(
    file: UploadedFileData,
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
  ): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const storagePath = this.storageRepository.buildTemporaryPath(extname(file.originalname).toLowerCase());
      yield* this.stageUploadedFile(file, storagePath);
      const checksum = file.buffer ? yield* this.cryptoRepository.sha256(file.buffer) : undefined;

      yield* this.jobRepository.queue({
        name: JobName.ActivityUpload,
        data: {
          userId,
          originalName: file.originalname,
          storagePath,
          ...(checksum && { checksum }),
          ...(options.activityName && { activityName: options.activityName }),
          ...(options.activityDescription && { activityDescription: options.activityDescription }),
          ...(options.activitySport && { activitySport: options.activitySport }),
          ...(options.activityTags?.length && { activityTags: options.activityTags }),
          ...(options.takeoutImportId && { takeoutImportId: options.takeoutImportId }),
          ...(options.takeoutItemKey && { takeoutItemKey: options.takeoutItemKey }),
          ...(options.images?.length && { images: options.images }),
        },
      });
    });
  }

  private stageUploadedFile(file: UploadedFileData, storagePath: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      if ('buffer' in file && file.buffer) {
        yield* this.storageRepository.write(storagePath, file.buffer);
        return;
      }
      const importFile = this.localFiles.importFile?.bind(this.localFiles);
      if (!importFile) {
        return yield* Effect.die(new Error('The configured storage does not support importing local files'));
      }
      yield* fromPromise(() => importFile(file.path, storagePath));
    });
  }

  private discardUploadedFile(file: UploadedFileData): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      if (!('path' in file) || !file.path) {
        return;
      }
      const deleteExternal = this.localFiles.deleteExternal?.bind(this.localFiles);
      if (!deleteExternal) {
        return yield* Effect.die(new Error('The configured storage does not support deleting local files'));
      }
      yield* fromPromise(() => deleteExternal(file.path));
    });
  }
}
