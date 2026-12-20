import { Effect } from 'effect';
import { extname } from 'node:path';
import type { ImageProcessor } from 'src/contracts/image-processor';
import { inTransaction } from 'src/contracts/transaction.repository';
import { fromPromise, squashCause } from 'src/effect';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { IMAGE_MIME_TYPES, IMAGE_PROCESSING_VERSION } from 'src/constants';
import { ActivityImage, ActivityImageFile } from 'src/db/schema';
import { JobName, JobStatus } from 'src/enum';
import { BadRequestError, JobError, NotFoundError, PayloadTooLargeError, type AppError } from 'src/errors';
import type { ActivityMediaVariant } from 'src/schema/tables/activity-image-file.table';
import type { ActivityVideoService } from 'src/services/activity-video.service';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import type { KondisTransaction } from 'src/types';
import { JobOf } from 'src/types/jobs';
import { BufferedUploadedFileData } from 'src/types/uploads';
import { toActivityMediaDto, uploadChunkPaths } from 'src/utils/activity-media';
import { toActivityDto } from 'src/utils/direct-activity';
import { isSupportedImage } from 'src/utils/image-ingest';

export class ActivityImageService extends BaseService {
  constructor(
    deps: BaseServiceDeps,
    private readonly images: ImageProcessor,
    // Takes the videos a takeout staged with its photos.
    private readonly videos?: Pick<ActivityVideoService, 'queueStaged'>,
  ) {
    super(deps);
  }

  upload(activityId: string, file: BufferedUploadedFileData | undefined, caption: string | undefined, userId: string) {
    return Effect.gen(this, function* () {
      if (!file) {
        return yield* Effect.fail(new BadRequestError({ message: 'Missing image upload' }));
      }
      if (file.buffer.length > UPLOAD_LIMITS.imageFileBytes) {
        return yield* Effect.fail(
          new PayloadTooLargeError({ message: `Image exceeds ${UPLOAD_LIMITS.imageFileBytes} bytes` }),
        );
      }

      const activity = yield* this.activityRepository.getById(activityId, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const checksum = yield* this.cryptoRepository.sha256(file.buffer);
      const existing = yield* this.mediaRepository.getByActivityChecksum(activity.id, checksum);
      // A photo that failed to process is processed again from this upload.
      if (existing && existing.status !== 'failed') {
        return this.toDto(existing, yield* this.mediaRepository.getFiles(existing.id));
      }

      const storagePath = this.storageRepository.buildTemporaryPath(extname(file.originalname).toLowerCase() || '.bin');
      yield* this.storageRepository.write(storagePath, file.buffer);
      const sortOrder = yield* this.mediaRepository.nextSortOrder(activity.id);
      const [image] = yield* inTransaction(this.databaseRepository, (trx) =>
        this.queueForActivity(
          activity.id,
          [
            {
              originalName: file.originalname,
              storagePath,
              checksum,
              caption: caption?.trim() || undefined,
              sortOrder,
            },
          ],
          trx,
        ),
      );

      return this.toDto(image!, []);
    });
  }

  queueForActivity(
    activityId: string,
    stages: {
      originalName: string;
      storagePath: string;
      checksum: string;
      caption?: string | null;
      sortOrder: number;
      kind?: 'video';
      size?: number;
    }[],
    executor?: KondisTransaction,
  ): Effect.Effect<ActivityImage[], AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId, undefined, executor);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const run = (trx: KondisTransaction) =>
        Effect.forEach(stages, (stage) =>
          Effect.gen(this, function* () {
            if (stage.kind === 'video') {
              if (this.videos) {
                return yield* this.videos.queueStaged(
                  activityId,
                  { ...stage, caption: stage.caption ?? undefined },
                  trx,
                );
              }
              yield* this.jobRepository.queue(
                { name: JobName.FileDelete, data: { paths: [stage.storagePath] } },
                { transaction: trx },
              );
              return;
            }
            const stored =
              (yield* this.mediaRepository.getByActivityChecksum(activityId, stage.checksum, trx)) ??
              (yield* this.mediaRepository.create(
                {
                  activity_id: activityId,
                  checksum: stage.checksum,
                  original_name: stage.originalName,
                  caption: stage.caption ?? null,
                  sort_order: stage.sortOrder,
                  status: 'pending',
                  processing_version: IMAGE_PROCESSING_VERSION,
                },
                trx,
              ));
            const image =
              stored.status === 'failed'
                ? ((yield* this.mediaRepository.update(stored.id, { status: 'pending', error: null }, trx)) ?? stored)
                : stored;
            if (image.status !== 'ready') {
              yield* this.jobRepository.queue(
                {
                  name: JobName.ActivityImageIngest,
                  data: {
                    imageId: image.id,
                    uploadId: activity.upload_id,
                    storagePath: stage.storagePath,
                    originalName: stage.originalName,
                    checksum: stage.checksum,
                  },
                },
                { transaction: trx },
              );
            }
            return image;
          }),
        );
      const queued = yield* executor ? run(executor) : inTransaction(this.databaseRepository, run);
      return queued.filter((image): image is ActivityImage => image !== undefined);
    });
  }

  list(activityId: string, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId);
      if (!activity || !(yield* this.socialRepository.canViewActivity(activityId, userId))) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const rows = yield* this.mediaRepository.listForActivity(activity.id);
      return yield* Effect.forEach(
        rows.filter((row) => row.status === 'ready'),
        (row) => Effect.map(this.mediaRepository.getFiles(row.id), (files) => this.toDto(row, files)),
        { concurrency: 'unbounded' },
      );
    });
  }

  update(activityId: string, imageId: string, input: { caption?: string | null; sortOrder?: number }, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const image = yield* this.mediaRepository.getById(imageId, userId);
      if (!image || image.activity_id !== activity.id) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} does not exist` }));
      }
      const updated = yield* this.mediaRepository.update(imageId, {
        caption: input.caption === undefined ? undefined : input.caption?.trim() || null,
        sort_order: input.sortOrder,
      });
      return this.toDto(updated ?? image, yield* this.mediaRepository.getFiles(imageId));
    });
  }

  delete(activityId: string, imageId: string, userId: string): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId, userId);
      if (!activity) {
        return false;
      }
      const image = yield* this.mediaRepository.getById(imageId, userId);
      if (!image || image.activity_id !== activity.id) {
        return false;
      }
      const files = yield* this.mediaRepository.getFiles(imageId);
      yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          yield* this.mediaRepository.delete(imageId, trx);
          const paths = [...files.map((file) => file.storage_path), ...uploadChunkPaths(image)];
          if (paths.length > 0) {
            yield* this.jobRepository.queue({ name: JobName.FileDelete, data: { paths } }, { transaction: trx });
          }
        }),
      );
      return true;
    });
  }

  getFile(
    imageId: string,
    variant: ActivityMediaVariant,
    userId: string,
  ): Effect.Effect<ActivityImageFile & { absolutePath: string }, AppError> {
    return Effect.gen(this, function* () {
      const image = yield* this.mediaRepository.getById(imageId);
      if (!image) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} does not exist` }));
      }
      const activity = yield* this.activityRepository.getById(image.activity_id);
      if (!activity || !(yield* this.socialRepository.canViewActivity(activity.id, userId))) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} does not exist` }));
      }
      const files = yield* this.mediaRepository.getFiles(imageId);
      const file = files.find((item) => item.variant === variant);
      if (!file) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} variant ${variant} is not ready` }));
      }
      return { ...file, absolutePath: this.storageRepository.reference(file.storage_path) };
    });
  }

  handleIngest({
    imageId,
    storagePath,
    originalName: _originalName,
    checksum,
  }: JobOf<JobName.ActivityImageIngest>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const image = yield* this.mediaRepository.getById(imageId);
      if (!image) {
        return JobStatus.Skipped;
      }
      return yield* Effect.gen(this, function* () {
        const buffer = yield* this.storageRepository.read(storagePath);
        if ((yield* this.cryptoRepository.sha256(buffer)) !== checksum) {
          return yield* Effect.fail(new JobError({ message: 'Image upload checksum mismatch' }));
        }
        // One reading of the photo gives its metadata, preview and thumbnail, so its bytes travel once.
        const { metadata, variants, error } = yield* fromPromise(() => this.images.ingest(buffer));
        if (!isSupportedImage(metadata)) {
          return yield* Effect.fail(new JobError({ message: 'Unsupported or invalid image' }));
        }
        const { format } = metadata;
        const mimeType = IMAGE_MIME_TYPES[format];
        const extension = format === 'jpeg' ? '.jpg' : `.${format}`;
        // A photo that could not be resized keeps its original, so its thumbnails can be made later.
        const files = [
          { variant: 'original' as const, extension, mimeType, data: buffer, info: metadata },
          ...(variants
            ? [
                { variant: 'preview' as const, extension: '.jpg', mimeType: 'image/jpeg', ...variants.preview },
                { variant: 'thumbnail' as const, extension: '.webp', mimeType: 'image/webp', ...variants.thumbnail },
              ]
            : []),
        ].map((file) => ({
          ...file,
          path: this.storageRepository.buildImagePath(imageId, file.variant, file.extension),
        }));
        yield* Effect.all(
          files.map((file) => this.storageRepository.write(file.path, file.data)),
          { concurrency: 'unbounded' },
        );
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.mediaRepository.upsertFiles(
              files.map((file) => ({
                image_id: imageId,
                variant: file.variant,
                storage_path: file.path,
                mime_type: file.mimeType,
                byte_size: file.data.length,
                width: file.info.width,
                height: file.info.height,
              })),
              trx,
            );
            yield* this.mediaRepository.update(
              imageId,
              {
                mime_type: mimeType,
                byte_size: buffer.length,
                width: metadata.width,
                height: metadata.height,
                status: variants ? 'ready' : 'pending',
                error: null,
              },
              trx,
            );
          }),
        );
        if (!variants) {
          return yield* Effect.fail(new JobError({ message: error ?? 'The image could not be resized' }));
        }
        yield* this.announceReady(image);
        return JobStatus.Success;
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.gen(this, function* () {
            const error = squashCause(cause);
            yield* this.mediaRepository.update(imageId, {
              status: 'failed',
              error: error instanceof Error ? error.message : String(error),
            });
            return yield* Effect.failCause(cause);
          }),
        ),
      );
    });
  }

  handleAttach({ uploadId, images }: JobOf<JobName.ActivityImageAttach>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getByUploadId(uploadId);
      if (!activity) {
        return JobStatus.Skipped;
      }
      yield* this.queueForActivity(activity.id, images);
      return JobStatus.Success;
    });
  }

  handleGenerateThumbnails({ id }: JobOf<JobName.ActivityImageGenerateThumbnails>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const image = yield* this.mediaRepository.getById(id);
      if (!image) {
        return JobStatus.Skipped;
      }
      const files = yield* this.mediaRepository.getFiles(id);
      const original = files.find((file) => file.variant === 'original');
      if (!original) {
        return JobStatus.Skipped;
      }
      return yield* Effect.gen(this, function* () {
        const input = yield* this.storageRepository.read(original.storage_path);
        const preview = yield* fromPromise(() => this.images.transform(input, 'preview'));
        const thumbnail = yield* fromPromise(() => this.images.transform(input, 'thumbnail'));
        const previewPath = this.storageRepository.buildImagePath(id, 'preview', '.jpg');
        const thumbnailPath = this.storageRepository.buildImagePath(id, 'thumbnail', '.webp');
        yield* Effect.all(
          [
            this.storageRepository.write(previewPath, preview.data),
            this.storageRepository.write(thumbnailPath, thumbnail.data),
          ],
          { concurrency: 'unbounded' },
        );
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.mediaRepository.upsertFile(
              {
                image_id: id,
                variant: 'preview',
                storage_path: previewPath,
                mime_type: 'image/jpeg',
                byte_size: preview.data.length,
                width: preview.info.width,
                height: preview.info.height,
              },
              trx,
            );
            yield* this.mediaRepository.upsertFile(
              {
                image_id: id,
                variant: 'thumbnail',
                storage_path: thumbnailPath,
                mime_type: 'image/webp',
                byte_size: thumbnail.data.length,
                width: thumbnail.info.width,
                height: thumbnail.info.height,
              },
              trx,
            );
            yield* this.mediaRepository.update(id, { status: 'ready', error: null }, trx);
          }),
        );
        yield* this.announceReady(image);
        return JobStatus.Success;
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.gen(this, function* () {
            const error = squashCause(cause);
            yield* this.mediaRepository.update(id, {
              status: 'failed',
              error: error instanceof Error ? error.message : String(error),
            });
            return yield* Effect.failCause(cause);
          }),
        ),
      );
    });
  }

  handleQueueAll({ force = false }: JobOf<JobName.ActivityImageGenerateQueueAll>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const rows = yield* this.mediaRepository.listForThumbnailGeneration(force);
      for (const row of rows) {
        yield* this.jobRepository.queue({ name: JobName.ActivityImageGenerateThumbnails, data: { id: row.id } });
      }
      return JobStatus.Success;
    });
  }

  // Open activity screens reload on this, which shows them the new photo. The photo is ready whether or not they hear.
  private announceReady(image: Pick<ActivityImage, 'id' | 'activity_id'>) {
    return this.announceActivity(image.activity_id).pipe(
      Effect.catchAllCause((cause) =>
        Effect.sync(() =>
          this.logger.warn(`Could not announce the ready image ${image.id}: ${String(squashCause(cause))}`),
        ),
      ),
    );
  }

  private announceActivity(activityId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId);
      if (activity) {
        yield* this.eventRepository.emit('ActivityUpdate', toActivityDto(activity));
      }
    });
  }

  private toDto(image: ActivityImage, files: ActivityImageFile[]) {
    return toActivityMediaDto(image, files);
  }
}
