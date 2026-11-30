import { Cause, Effect } from 'effect';
import { extname } from 'node:path';
import sharp from 'sharp';
import { fromPromise, runEffect } from 'src/effect';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import {
  IMAGE_MIME_TYPES,
  IMAGE_PREVIEW_SIZE,
  IMAGE_PROCESSING_VERSION,
  IMAGE_SUPPORTED_FORMATS,
  IMAGE_THUMBNAIL_SIZE,
} from 'src/constants';
import { ActivityImage, ActivityImageFile } from 'src/db/schema';
import { JobName, JobStatus } from 'src/enum';
import { BadRequestException, NotFoundException, PayloadTooLargeException } from 'src/errors';
import { BaseService } from 'src/services/base.service';
import type { KondisTransaction } from 'src/types';
import { JobOf } from 'src/types/jobs';
import { BufferedUploadedFileData } from 'src/types/uploads';

export class ActivityImageService extends BaseService {
  upload(activityId: string, file: BufferedUploadedFileData | undefined, caption: string | undefined, userId: string) {
    return Effect.gen(this, function* () {
      if (!file) {
        return yield* Effect.fail(new BadRequestException('Missing image upload'));
      }
      if (file.buffer.length > UPLOAD_LIMITS.imageFileBytes) {
        return yield* Effect.fail(new PayloadTooLargeException(`Image exceeds ${UPLOAD_LIMITS.imageFileBytes} bytes`));
      }

      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundException(`Activity ${activityId} does not exist`));
      }
      const checksum = yield* fromPromise(() => this.cryptoRepository.sha256(file.buffer));
      const existing = yield* fromPromise(() => this.mediaRepository.getByActivityChecksum(activity.id, checksum));
      if (existing) {
        return this.toDto(existing, yield* fromPromise(() => this.mediaRepository.getFiles(existing.id)));
      }

      const storagePath = this.storageRepository.buildTemporaryPath(extname(file.originalname).toLowerCase() || '.bin');
      yield* fromPromise(() => this.storageRepository.write(storagePath, file.buffer));
      const sortOrder = yield* fromPromise(() => this.mediaRepository.nextSortOrder(activity.id));
      const image = yield* fromPromise(() =>
        this.databaseRepository.withTransaction((trx) =>
          runEffect(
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
          ).then(([created]) => created!),
        ),
      );

      return this.toDto(image, []);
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
    }[],
    executor?: KondisTransaction,
  ): Effect.Effect<ActivityImage[], Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundException(`Activity ${activityId} does not exist`));
      }
      const run = async (trx: KondisTransaction) => {
        const result: ActivityImage[] = [];
        for (const stage of stages) {
          let image = await this.mediaRepository.getByActivityChecksum(activityId, stage.checksum, trx);
          if (!image) {
            image = await this.mediaRepository.create(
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
            );
          }
          result.push(image);
          if (image.status !== 'ready') {
            await this.jobRepository.queue(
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
        }
        return result;
      };
      return yield* fromPromise(() => (executor ? run(executor) : this.databaseRepository.withTransaction(run)));
    });
  }

  list(activityId: string, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId));
      if (!activity || !(yield* fromPromise(() => this.socialRepository.canViewActivity(activityId, userId)))) {
        return yield* Effect.fail(new NotFoundException(`Activity ${activityId} does not exist`));
      }
      const rows = yield* fromPromise(() => this.mediaRepository.listForActivity(activity.id));
      return yield* fromPromise(() =>
        Promise.all(
          rows
            .filter((row) => row.status === 'ready')
            .map(async (row) => this.toDto(row, await this.mediaRepository.getFiles(row.id))),
        ),
      );
    });
  }

  update(activityId: string, imageId: string, input: { caption?: string | null; sortOrder?: number }, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundException(`Activity ${activityId} does not exist`));
      }
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId, userId));
      if (!image || image.activity_id !== activity.id) {
        return yield* Effect.fail(new NotFoundException(`Image ${imageId} does not exist`));
      }
      const updated = yield* fromPromise(() =>
        this.mediaRepository.update(imageId, {
          caption: input.caption === undefined ? undefined : input.caption?.trim() || null,
          sort_order: input.sortOrder,
        }),
      );
      return this.toDto(updated ?? image, yield* fromPromise(() => this.mediaRepository.getFiles(imageId)));
    });
  }

  delete(activityId: string, imageId: string, userId: string): Effect.Effect<boolean, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId, userId));
      if (!activity) {
        return false;
      }
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId, userId));
      if (!image || image.activity_id !== activity.id) {
        return false;
      }
      const files = yield* fromPromise(() => this.mediaRepository.getFiles(imageId));
      yield* fromPromise(() =>
        this.databaseRepository.withTransaction(async (trx) => {
          await this.mediaRepository.delete(imageId, trx);
          if (files.length > 0) {
            await this.jobRepository.queue(
              { name: JobName.FileDelete, data: { paths: files.map((file) => file.storage_path) } },
              { transaction: trx },
            );
          }
        }),
      );
      return true;
    });
  }

  getFile(
    imageId: string,
    variant: 'original' | 'thumbnail' | 'preview',
    userId: string,
  ): Effect.Effect<ActivityImageFile & { absolutePath: string }, Error> {
    return Effect.gen(this, function* () {
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId));
      if (!image) {
        return yield* Effect.fail(new NotFoundException(`Image ${imageId} does not exist`));
      }
      const activity = yield* fromPromise(() => this.activityRepository.getById(image.activity_id));
      if (!activity || !(yield* fromPromise(() => this.socialRepository.canViewActivity(activity.id, userId)))) {
        return yield* Effect.fail(new NotFoundException(`Image ${imageId} does not exist`));
      }
      const files = yield* fromPromise(() => this.mediaRepository.getFiles(imageId));
      const file = files.find((item) => item.variant === variant);
      if (!file) {
        return yield* Effect.fail(new NotFoundException(`Image ${imageId} variant ${variant} is not ready`));
      }
      return { ...file, absolutePath: this.storageRepository.reference(file.storage_path) };
    });
  }

  handleIngest({
    imageId,
    storagePath,
    originalName: _originalName,
    checksum,
  }: JobOf<JobName.ActivityImageIngest>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId));
      if (!image) {
        return JobStatus.Skipped;
      }
      return yield* Effect.gen(this, function* () {
        const buffer = yield* fromPromise(() => this.storageRepository.read(storagePath));
        if ((yield* fromPromise(() => this.cryptoRepository.sha256(buffer))) !== checksum) {
          return yield* Effect.fail(new Error('Image upload checksum mismatch'));
        }
        const metadata = yield* fromPromise(() =>
          sharp(buffer, { limitInputPixels: UPLOAD_LIMITS.imagePixels }).metadata(),
        );
        const format = metadata.format ?? '';
        if (!IMAGE_SUPPORTED_FORMATS.has(format) || !metadata.width || !metadata.height) {
          return yield* Effect.fail(new Error('Unsupported or invalid image'));
        }
        const mimeType = IMAGE_MIME_TYPES[format];
        const extension = format === 'jpeg' ? '.jpg' : `.${format}`;
        const permanentPath = this.storageRepository.buildImagePath(imageId, 'original', extension);
        yield* fromPromise(() => this.storageRepository.write(permanentPath, buffer));
        yield* fromPromise(() =>
          this.databaseRepository.withTransaction(async (trx) => {
            await this.mediaRepository.upsertFile(
              {
                image_id: imageId,
                variant: 'original',
                storage_path: permanentPath,
                mime_type: mimeType,
                byte_size: buffer.length,
                width: metadata.width!,
                height: metadata.height!,
              },
              trx,
            );
            await this.mediaRepository.update(
              imageId,
              {
                mime_type: mimeType,
                byte_size: buffer.length,
                width: metadata.width,
                height: metadata.height,
                status: 'pending',
                error: null,
              },
              trx,
            );
            await this.jobRepository.queue(
              { name: JobName.ActivityImageGenerateThumbnails, data: { id: imageId } },
              { transaction: trx },
            );
          }),
        );
        return JobStatus.Success;
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.gen(this, function* () {
            const error = Cause.squash(cause);
            yield* fromPromise(() =>
              this.mediaRepository.update(imageId, {
                status: 'failed',
                error: error instanceof Error ? error.message : String(error),
              }),
            );
            return yield* Effect.failCause(cause);
          }),
        ),
      );
    });
  }

  handleAttach({ uploadId, images }: JobOf<JobName.ActivityImageAttach>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getByUploadId(uploadId));
      if (!activity) {
        return JobStatus.Skipped;
      }
      yield* this.queueForActivity(activity.id, images);
      return JobStatus.Success;
    });
  }

  handleGenerateThumbnails({ id }: JobOf<JobName.ActivityImageGenerateThumbnails>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const image = yield* fromPromise(() => this.mediaRepository.getById(id));
      if (!image) {
        return JobStatus.Skipped;
      }
      const files = yield* fromPromise(() => this.mediaRepository.getFiles(id));
      const original = files.find((file) => file.variant === 'original');
      if (!original) {
        return JobStatus.Skipped;
      }
      return yield* Effect.gen(this, function* () {
        const input = yield* fromPromise(() => this.storageRepository.read(original.storage_path));
        const preview = yield* fromPromise(() =>
          sharp(input)
            .rotate()
            .resize(IMAGE_PREVIEW_SIZE, IMAGE_PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 80 })
            .toBuffer({ resolveWithObject: true }),
        );
        const thumbnail = yield* fromPromise(() =>
          sharp(input)
            .rotate()
            .resize(IMAGE_THUMBNAIL_SIZE, IMAGE_THUMBNAIL_SIZE, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer({ resolveWithObject: true }),
        );
        const previewPath = this.storageRepository.buildImagePath(id, 'preview', '.jpg');
        const thumbnailPath = this.storageRepository.buildImagePath(id, 'thumbnail', '.webp');
        yield* fromPromise(() =>
          Promise.all([
            this.storageRepository.write(previewPath, preview.data),
            this.storageRepository.write(thumbnailPath, thumbnail.data),
          ]),
        );
        yield* fromPromise(() =>
          this.databaseRepository.withTransaction(async (trx) => {
            await this.mediaRepository.upsertFile(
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
            await this.mediaRepository.upsertFile(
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
            await this.mediaRepository.update(id, { status: 'ready', error: null }, trx);
          }),
        );
        return JobStatus.Success;
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.gen(this, function* () {
            const error = Cause.squash(cause);
            yield* fromPromise(() =>
              this.mediaRepository.update(id, {
                status: 'failed',
                error: error instanceof Error ? error.message : String(error),
              }),
            );
            return yield* Effect.failCause(cause);
          }),
        ),
      );
    });
  }

  handleQueueAll({ force = false }: JobOf<JobName.ActivityImageGenerateQueueAll>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const rows = yield* fromPromise(() => this.mediaRepository.listForThumbnailGeneration(force));
      for (const row of rows) {
        yield* fromPromise(() =>
          this.jobRepository.queue({ name: JobName.ActivityImageGenerateThumbnails, data: { id: row.id } }),
        );
      }
      return JobStatus.Success;
    });
  }

  private toDto(image: ActivityImage, files: ActivityImageFile[]) {
    return {
      id: image.id,
      caption: image.caption,
      sortOrder: image.sort_order,
      width: image.width,
      height: image.height,
      status: image.status,
      thumbnail: files.some((file) => file.variant === 'thumbnail')
        ? `/api/v1/activity-images/${image.id}/thumbnail`
        : null,
      preview: files.some((file) => file.variant === 'preview') ? `/api/v1/activity-images/${image.id}/preview` : null,
      original: files.some((file) => file.variant === 'original')
        ? `/api/v1/activity-images/${image.id}/original`
        : null,
    };
  }
}
