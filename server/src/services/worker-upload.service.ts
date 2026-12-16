import { Effect } from 'effect';
import { ACTIVITY_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { inTransaction } from 'src/contracts/transaction.repository';
import {
  ActivityUploadDto,
  ActivityUploadFieldsDto,
  FitUploadResponseDto,
  TakeoutActivityMetadataDto,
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
} from 'src/enum';
import { BadRequestError, JobError, NotFoundError, PayloadTooLargeError, type AppError } from 'src/errors';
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
import { submitTakeoutItem } from 'src/services/takeout-item.service';
import type { TakeoutImportItem } from 'src/types';
import type { JobOf } from 'src/types/jobs';
import type { UploadedFileData } from 'src/types/uploads';
import { stageTakeoutPhoto } from 'src/utils/takeout-photo';

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index === -1 ? '' : name.slice(index).toLowerCase();
};

export class WorkerUploadService extends BaseService {
  constructor(
    deps: BaseServiceDeps,
    private readonly activityUploads = new ActivityUploadService(deps.uploadRepository, deps.jobRepository),
  ) {
    super(deps);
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
        if (!file || !('buffer' in file) || !file.buffer) {
          return yield* Effect.fail(new BadRequestError({ message: 'Missing file upload' }));
        }
        const buffer = file.buffer;
        const extension = extensionOf(file.originalname);
        if (!ACTIVITY_FILE_EXTENSIONS.has(extension)) {
          return yield* Effect.fail(new BadRequestError({ message: 'Only .fit, .tcx and .gpx files are accepted' }));
        }
        if (file.size > UPLOAD_LIMITS.activityFileBytes) {
          return yield* Effect.fail(
            new PayloadTooLargeError({ message: `Activity file exceeds ${UPLOAD_LIMITS.activityFileBytes} bytes` }),
          );
        }

        const storagePath = this.storageRepository.buildTemporaryPath(extension);
        yield* this.storageRepository.write(storagePath, buffer);
        yield* Effect.gen(this, function* () {
          const checksum = yield* this.cryptoRepository.sha256(buffer);
          yield* this.jobRepository.queue({
            name: JobName.ActivityUpload,
            data: {
              userId,
              originalName: file.originalname,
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
        return { byteSize: file.size, queued: true };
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
        const buffer = file.buffer;
        const extension = extensionOf(file.originalname);
        if (!ACTIVITY_FILE_EXTENSIONS.has(extension)) {
          return yield* Effect.fail(new BadRequestError({ message: 'Only .fit, .tcx and .gpx files are accepted' }));
        }
        if (file.size > UPLOAD_LIMITS.activityFileBytes) {
          return yield* Effect.fail(
            new PayloadTooLargeError({ message: `Activity file exceeds ${UPLOAD_LIMITS.activityFileBytes} bytes` }),
          );
        }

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

  createTakeoutImport(userId: string) {
    return Effect.gen(this, function* () {
      const importId = crypto.randomUUID();
      yield* this.takeoutRepository.create(importId, userId);
      return { importId, status: 'scanning' as const };
    });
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
    const submit = Effect.gen(this, function* () {
      const images = yield* this.takeoutRepository.getStagedPhotos(importId, userId, metadata.itemKey);
      return yield* this.uploadActivity(file, userId, {
        activityName: metadata.name ?? undefined,
        activityDescription: metadata.description ?? undefined,
        activitySport: metadata.sport ?? undefined,
        activityTags: metadata.tags,
        takeoutImportId: importId,
        takeoutItemKey: metadata.itemKey,
        images,
      });
    });
    return submitTakeoutItem(
      this.takeoutRepository,
      importId,
      userId,
      metadata.itemKey,
      TakeoutImportItemKind.Activity,
      submit,
    );
  }

  submitTakeoutManual(importId: string, userId: string, item: TakeoutManualItemDto): Effect.Effect<boolean, AppError> {
    const submit = Effect.gen(this, function* () {
      const images = yield* this.takeoutRepository.getStagedPhotos(importId, userId, item.itemKey);
      yield* this.jobRepository.queue({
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

  cancelTakeoutImport(importId: string, userId: string): Effect.Effect<boolean, AppError> {
    return this.takeoutRepository.cancel(importId, userId);
  }

  failTakeoutItem(importId: string, userId: string, itemKey: string, error: string): Effect.Effect<boolean, AppError> {
    this.logger.warn(`Takeout import ${importId} item ${itemKey} failed in the browser: ${error.slice(0, 1024)}`);
    return this.takeoutRepository.failItem(importId, userId, itemKey, error);
  }

  getTakeoutImportStatus(id: string, userId: string) {
    return Effect.gen(this, function* () {
      const record = yield* this.takeoutRepository.get(id, userId);
      if (!record) {
        return yield* Effect.fail(new NotFoundError({ message: 'Takeout import not found' }));
      }
      const failures = record.failed > 0 ? yield* this.takeoutRepository.listFailures(id, userId) : [];
      return {
        importId: record.importId,
        status: record.status,
        total: record.total,
        uploaded: record.uploaded,
        processed: record.processed,
        failed: record.failed,
        duplicates: record.duplicates,
        error: record.error,
        failures,
      };
    });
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
          return yield* this.handleExistingActivityUpload(existing.id, originalName, storagePath, {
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

      const existing = yield* this.uploadRepository.getByChecksum(checksum, userId);
      if (existing) {
        return yield* this.handleExistingActivityUpload(existing.id, originalName, storagePath, {
          activityTags,
          images,
          takeoutImportId,
          takeoutItemKey,
          uploadRequestId,
        });
      }

      const permanentStoragePath = this.storageRepository.buildPath(userId, checksum, extension);
      // The staged bytes are already in memory. Writing them directly avoids a
      // second complete R2 read just to copy the temporary object.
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
      if (!registration.created) {
        if (takeoutImportId && takeoutItemKey) {
          yield* this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Duplicate,
          );
        }
        yield* this.storageRepository.delete(storagePath);
        return JobStatus.Skipped;
      }

      yield* this.storageRepository.delete(storagePath);
      return JobStatus.Success;
    });
  }

  private handleExistingActivityUpload(
    uploadId: string,
    originalName: string,
    storagePath: string,
    {
      uploadRequestId,
      ...options
    }: Pick<
      JobOf<JobName.ActivityUpload>,
      'activityTags' | 'images' | 'takeoutImportId' | 'takeoutItemKey' | 'uploadRequestId'
    >,
  ): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      yield* linkUploadRequest(this.uploadRepository, uploadRequestId, uploadId, false);
      const activity = yield* this.activityRepository.getByUploadId(uploadId);
      if (activity) {
        yield* this.eventRepository.emit(
          'ActivityUploadSkipped',
          { id: activity.id, name: activity.name, sport: activity.sport as ActivityTypeEnum },
          originalName,
        );
      }
      if (options.images?.length) {
        yield* this.jobRepository.queue({
          name: JobName.ActivityParse,
          data: { id: uploadId, ...options },
        });
      }
      const { takeoutImportId, takeoutItemKey } = options;
      if (takeoutImportId && takeoutItemKey) {
        yield* this.takeoutRepository.completeItem(
          takeoutImportId,
          takeoutItemKey,
          TakeoutImportItemTerminalStatus.Duplicate,
        );
      }
      yield* this.storageRepository.delete(storagePath);
      return JobStatus.Skipped;
    });
  }
}
