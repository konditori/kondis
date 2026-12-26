import { Effect } from 'effect';
import { extname } from 'node:path';
import type { ImageProcessor } from 'src/contracts/image-processor';
import { inTransaction } from 'src/contracts/transaction.repository';
import { fromPromise, squashCause } from 'src/effect';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { IMAGE_MEDIUM_PROCESSING_VERSION, IMAGE_MIME_TYPES, IMAGE_PROCESSING_VERSION } from 'src/constants';
import { ActivityImage, ActivityImageFile } from 'src/db/schema';
import { JobName, JobStatus } from 'src/enum';
import { BadRequestError, JobError, NotFoundError, PayloadTooLargeError, type AppError } from 'src/errors';
import type { ActivityVideoService } from 'src/services/activity-video.service';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import type { KondisTransaction } from 'src/types';
import { JobItem, JobOf } from 'src/types/jobs';
import { BufferedUploadedFileData } from 'src/types/uploads';
import {
  mediumPathBeside,
  storedMediaPaths,
  toActivityMediaDto,
  uploadChunkPaths,
  type ServedMediaVariant,
} from 'src/utils/activity-media';
import { toActivityDto } from 'src/utils/direct-activity';
import { isSupportedImage } from 'src/utils/image-ingest';

const QUEUE_ALL_PAGE_SIZE = 1000;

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
    imported = false,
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
                    ...(imported && { imported }),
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
          const paths = [...storedMediaPaths(image, files), ...uploadChunkPaths(image)];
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
    variant: ServedMediaVariant,
    userId: string,
  ): Effect.Effect<Pick<ActivityImageFile, 'storage_path' | 'mime_type'> & { absolutePath: string }, AppError> {
    return Effect.gen(this, function* () {
      const file = yield* this.mediaRepository.getViewableFile(imageId, variant, userId);
      if (!file) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} has no ${variant} variant` }));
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
      // Between two tries, an administrator may have had the photo made from its stored original.
      if (!image || image.status === 'ready') {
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
        const previewPath = files.find((file) => file.variant === 'preview')?.path;
        const processing_version =
          variants && previewPath ? yield* this.storeMedium(imageId, variants.preview.data, previewPath) : undefined;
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
            const described = {
              mime_type: mimeType,
              byte_size: buffer.length,
              width: metadata.width,
              height: metadata.height,
              error: null,
            };
            yield* variants
              ? this.mediaRepository.update(imageId, { ...described, status: 'ready', processing_version }, trx)
              : this.mediaRepository.updateUnlessReady(imageId, { ...described, status: 'pending' }, trx);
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
            yield* this.mediaRepository.updateUnlessReady(imageId, {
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
      yield* this.queueForActivity(activity.id, images, undefined, true);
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
      // The upload's own next try may have finished the photo since this was queued.
      if (files.some((file) => file.variant === 'thumbnail')) {
        return yield* this.addMedium(image, files);
      }
      if (!original) {
        return JobStatus.Skipped;
      }
      // A failure here changes nothing: the photo stays ready, or failed with what its upload said about it.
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
      const processing_version = yield* this.storeMedium(id, preview.data, previewPath);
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
          yield* this.mediaRepository.update(id, { status: 'ready', error: null, processing_version }, trx);
        }),
      );
      yield* this.announceReady(image);
      return JobStatus.Success;
    });
  }

  /*
  The medium size of a new photo, and the processing version the photo then has. It is made from the preview, so the
  original is not read again. A photo is as good as before without it, so a failure only leaves it out: cards show the
  preview then.
  */
  private storeMedium(id: string, preview: Buffer, previewPath: string): Effect.Effect<number> {
    return Effect.gen(this, function* () {
      const medium = yield* fromPromise(() => this.images.transform(preview, 'medium'));
      yield* this.storageRepository.write(mediumPathBeside(previewPath), medium.data);
      return IMAGE_MEDIUM_PROCESSING_VERSION;
    }).pipe(
      Effect.catchAllCause((cause) =>
        Effect.sync(() => {
          this.logger.warn(`Could not make the medium size of image ${id}: ${String(squashCause(cause))}`);
          return IMAGE_PROCESSING_VERSION;
        }),
      ),
    );
  }

  // Gives a finished photo the medium size it lacks. Nothing else about the photo changes.
  private addMedium(image: ActivityImage, files: ActivityImageFile[]): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const preview = files.find((file) => file.variant === 'preview');
      if (
        !preview ||
        image.kind === 'video' ||
        image.status !== 'ready' ||
        image.processing_version >= IMAGE_MEDIUM_PROCESSING_VERSION
      ) {
        return JobStatus.Skipped;
      }
      const input = yield* this.storageRepository.read(preview.storage_path);
      const medium = yield* fromPromise(() => this.images.transform(input, 'medium'));
      const path = mediumPathBeside(preview.storage_path);
      yield* this.storageRepository.write(path, medium.data);
      const updated = yield* this.mediaRepository.update(image.id, {
        processing_version: IMAGE_MEDIUM_PROCESSING_VERSION,
      });
      if (!updated) {
        // The photo was deleted meanwhile, with the files it had then.
        yield* this.storageRepository.delete(path);
        return JobStatus.Skipped;
      }
      return JobStatus.Success;
    });
  }

  handleQueueAll({ medium = false }: Partial<JobOf<JobName.ActivityImageGenerateQueueAll>> = {}): Effect.Effect<
    JobStatus,
    AppError
  > {
    return Effect.gen(this, function* () {
      let after: string | undefined;
      let total = 0;

      for (;;) {
        const page = { after, limit: QUEUE_ALL_PAGE_SIZE };
        const ids = yield* medium
          ? this.mediaRepository.getIdsWithoutMedium(page)
          : this.mediaRepository.getIdsWithoutThumbnail(page);
        if (ids.length === 0) {
          break;
        }

        const jobs: JobItem[] = ids.map((id) => ({ name: JobName.ActivityImageGenerateThumbnails, data: { id } }));
        yield* this.jobRepository.queueAll(jobs);

        total += ids.length;
        after = ids.at(-1);
      }

      this.logger.log(`Queued ${total} photo(s) for processing`);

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
