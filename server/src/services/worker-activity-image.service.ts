import { Effect } from 'effect';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { IMAGE_PROCESSING_VERSION } from 'src/constants';
import { inTransaction } from 'src/contracts/transaction.repository';
import { ActivityImage, ActivityImageFile } from 'src/db/schema';
import { ActivityImageSchema, type ActivityImageUpdateDto } from 'src/dtos/activity-image.dto';
import { fromPromise } from 'src/effect';
import { JobName } from 'src/enum';
import { BadRequestError, NotFoundError, PayloadTooLargeError } from 'src/errors';
import { BaseService } from 'src/services/base.service';
import type { KondisTransaction } from 'src/types';
import type { BufferedUploadedFileData } from 'src/types/uploads';

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index === -1 ? '' : name.slice(index).toLowerCase();
};

export class WorkerActivityImageService extends BaseService {
  upload(activityId: string, file: BufferedUploadedFileData | undefined, caption: string | undefined, userId: string) {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        if (!file) {
          return yield* Effect.fail(new BadRequestError({ message: 'Missing image upload' }));
        }
        if (file.buffer.length > UPLOAD_LIMITS.imageFileBytes) {
          return yield* Effect.fail(
            new PayloadTooLargeError({ message: `Image exceeds ${UPLOAD_LIMITS.imageFileBytes} bytes` }),
          );
        }
        const activity = yield* fromPromise(() => this.activityRepository.getById(activityId, userId));
        if (!activity) {
          return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
        }
        const checksum = yield* fromPromise(() => this.cryptoRepository.sha256(file.buffer));
        const existing = yield* fromPromise(() => this.mediaRepository.getByActivityChecksum(activity.id, checksum));
        if (existing) {
          return this.toDto(existing, yield* fromPromise(() => this.mediaRepository.getFiles(existing.id)));
        }
        const storagePath = this.storageRepository.buildTemporaryPath(extensionOf(file.originalname) || '.bin');
        yield* fromPromise(() => this.storageRepository.write(storagePath, file.buffer));
        return yield* Effect.gen(this, function* () {
          const sortOrder = yield* fromPromise(() => this.mediaRepository.nextSortOrder(activity.id));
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
        }).pipe(
          Effect.catchAllCause((cause) =>
            Effect.gen(this, function* () {
              yield* Effect.ignore(fromPromise(() => this.storageRepository.delete(storagePath)));
              return yield* Effect.failCause(cause);
            }),
          ),
        );
      }),
    );
  }

  queueForActivity(
    activityId: string,
    stages: Array<{
      originalName: string;
      storagePath: string;
      checksum: string;
      caption?: string | null;
      sortOrder: number;
    }>,
    executor?: KondisTransaction,
  ) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId, undefined, executor));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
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
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const images = yield* fromPromise(() => this.mediaRepository.listForActivity(activity.id));
      return images.map((image) => this.toDto(image, []));
    });
  }

  update(activityId: string, imageId: string, input: ActivityImageUpdateDto, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId, userId));
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId, userId));
      if (!activity || !image || image.activity_id !== activity.id) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} does not exist` }));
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
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId, userId));
      if (!activity || !image || image.activity_id !== activity.id) {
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

  getFile(imageId: string, variant: 'original' | 'thumbnail' | 'preview', userId: string) {
    return Effect.gen(this, function* () {
      const image = yield* fromPromise(() => this.mediaRepository.getById(imageId));
      if (!image) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} does not exist` }));
      }
      const activity = yield* fromPromise(() => this.activityRepository.getById(image.activity_id));
      if (!activity || !(yield* fromPromise(() => this.socialRepository.canViewActivity(activity.id, userId)))) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} does not exist` }));
      }
      const files = yield* fromPromise(() => this.mediaRepository.getFiles(imageId));
      const file = files.find((candidate) => candidate.variant === variant);
      if (!file) {
        return yield* Effect.fail(new NotFoundError({ message: `Image ${imageId} variant ${variant} is not ready` }));
      }
      return { ...file, absolutePath: this.storageRepository.reference(file.storage_path) };
    });
  }

  private toDto(image: ActivityImage, files: ActivityImageFile[]) {
    return ActivityImageSchema.parse({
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
    });
  }
}
