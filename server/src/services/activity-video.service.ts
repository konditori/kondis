import { Cause, Effect } from 'effect';

import { VIDEO_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { IMAGE_PROCESSING_VERSION } from 'src/constants';
import type { StorageRepository } from 'src/contracts/storage.repository';
import { inTransaction } from 'src/contracts/transaction.repository';
import {
  UnsupportedVideoError,
  type VideoOutputPart,
  type VideoProcessor,
  type VideoTask,
} from 'src/contracts/video-processor';
import type { ActivityImage, ActivityImageFile, NewActivityImageFile } from 'src/db/schema';
import type {
  ActivityUnfinishedVideoDto,
  ActivityVideoCreateDto,
  ActivityVideoUploadDto,
} from 'src/dtos/activity-image.dto';
import { fromPromise, squashCause } from 'src/effect';
import { JobName, JobStatus } from 'src/enum';
import {
  type AppError,
  BadRequestError,
  ConflictError,
  JobError,
  NotFoundError,
  PayloadTooLargeError,
} from 'src/errors';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import type { KondisTransaction } from 'src/types';
import type { IActivityImageStage, JobOf } from 'src/types/jobs';
import {
  fileExtension,
  toActivityMediaDto,
  uploadChunkPaths,
  VIDEO_MIME_TYPES,
  videoChunkCount,
  videoChunkPath,
} from 'src/utils/activity-media';
import { toActivityDto } from 'src/utils/direct-activity';
import { concatStreams, sha256Stream } from 'src/utils/streams';

// How long to wait before asking about a conversion again: soon at first, then less often. A short clip is converted in
// a few seconds, which whoever added it waits for. Nobody waits for the videos of an import.
export const collectDelaySeconds = (polls: number, imported = false): number =>
  polls < 10 && !imported ? 1 : polls < 20 ? 5 : polls < 68 ? 15 : 60;
// A conversion that is still not done after this many questions (about twelve hours) is given up.
export const COLLECT_POLL_LIMIT = 20 + 48 + 12 * 60 - 12;
// How often a video that the processor lost is handed over again.
const RESUBMIT_LIMIT = 3;

const OUTPUT_EXTENSIONS: Record<VideoOutputPart, string> = { video: '.mp4', preview: '.jpg', thumbnail: '.webp' };

// What an original can be stored as: a video's own extension, or none that is known.
const ORIGINAL_EXTENSIONS = [...VIDEO_FILE_EXTENSIONS, '.bin'];

// An id as the database gives it.
const VIDEO_ID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

const describe = (error: unknown): string => {
  const cause = error && typeof error === 'object' && 'cause' in error ? (error as { cause: unknown }).cause : error;
  return cause instanceof Error ? cause.message : String(cause);
};

/**
Videos on activities. A video arrives in chunks or from a takeout, is put together in storage as its original, and
is handed to the video processor, which makes an MP4 that plays everywhere and a frame to show before it plays. Jobs
of the videoProcessing queue move it along; none of them waits for the conversion itself.
*/
export class ActivityVideoService extends BaseService {
  private readonly rawStorage: StorageRepository;
  private readonly videoProcessing: boolean;

  constructor(
    deps: BaseServiceDeps,
    private readonly videos?: VideoProcessor,
  ) {
    super(deps);
    this.rawStorage = deps.storageRepository;
    this.videoProcessing = deps.videoProcessing ?? Boolean(videos);
  }

  // Whether videos can be added. An API process knows it without converting any videos itself.
  get enabled(): boolean {
    return this.videoProcessing;
  }

  createUpload(
    activityId: string,
    input: ActivityVideoCreateDto,
    userId: string,
  ): Effect.Effect<ActivityVideoUploadDto, AppError> {
    return Effect.gen(this, function* () {
      if (!this.enabled) {
        return yield* Effect.fail(new BadRequestError({ message: 'This server does not process videos' }));
      }
      const extension = fileExtension(input.filename);
      if (!VIDEO_FILE_EXTENSIONS.has(extension)) {
        return yield* Effect.fail(
          new BadRequestError({ message: `A video file ends in ${[...VIDEO_FILE_EXTENSIONS].join(', ')}` }),
        );
      }
      if (input.size > UPLOAD_LIMITS.videoFileBytes) {
        return yield* Effect.fail(
          new PayloadTooLargeError({ message: `A video is at most ${UPLOAD_LIMITS.videoFileBytes} bytes` }),
        );
      }
      const activity = yield* this.activityRepository.getById(activityId, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const sortOrder = yield* this.mediaRepository.nextSortOrder(activity.id);
      const video = yield* this.mediaRepository.create({
        activity_id: activity.id,
        kind: 'video',
        // A placeholder until the whole video has arrived and its real checksum is known.
        checksum: `upload:${this.cryptoRepository.uuid()}`,
        original_name: input.filename,
        caption: input.caption?.trim() || null,
        sort_order: sortOrder,
        status: 'uploading',
        processing_version: IMAGE_PROCESSING_VERSION,
        upload_size: input.size,
        upload_chunk_size: UPLOAD_LIMITS.videoChunkBytes,
        upload_received: 0,
      });
      return this.toUploadDto(video, []);
    });
  }

  getUpload(activityId: string, videoId: string, userId: string): Effect.Effect<ActivityVideoUploadDto, AppError> {
    return Effect.gen(this, function* () {
      const video = yield* this.ownVideo(activityId, videoId, userId);
      return this.toUploadDto(video, yield* this.mediaRepository.getFiles(video.id));
    });
  }

  /**
  The videos of one of the user's activities that the server has, but nobody can watch: they wait to be converted, are
  being converted, or could not be. An upload still on its way is left out, since only the device sending it can
  carry on with it.
  */
  listUnfinished(activityId: string, userId: string): Effect.Effect<ActivityUnfinishedVideoDto[], AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: `Activity ${activityId} does not exist` }));
      }
      const videos = yield* this.mediaRepository.listUnfinishedVideos(activity.id);
      return videos.map((video) => ({ ...this.toUploadDto(video, []), filename: video.original_name }));
    });
  }

  /**
  Stores one chunk of a video upload. A chunk that is already stored is answered with the upload as it is, so a
  client that lost a response can send it again. The last chunk queues the video for conversion.
  */
  receiveChunk(
    activityId: string,
    videoId: string,
    offset: number,
    body: Uint8Array,
    userId: string,
  ): Effect.Effect<ActivityVideoUploadDto, AppError> {
    return Effect.gen(this, function* () {
      const video = yield* this.ownVideo(activityId, videoId, userId);
      const size = video.upload_size ?? 0;
      const chunkSize = video.upload_chunk_size ?? UPLOAD_LIMITS.videoChunkBytes;
      const received = video.upload_received ?? 0;
      if (offset % chunkSize !== 0 || offset >= size) {
        return yield* Effect.fail(new BadRequestError({ message: 'The offset is not the start of a chunk' }));
      }
      // A chunk sent again, or one for an upload that is complete: the client learns where the upload stands.
      if (offset < received || video.status !== 'uploading') {
        return this.toUploadDto(video, []);
      }
      if (offset > received) {
        return yield* Effect.fail(new ConflictError({ message: `Send the chunk at offset ${received} first` }));
      }
      const expected = Math.min(chunkSize, size - offset);
      if (body.byteLength !== expected) {
        return yield* Effect.fail(new BadRequestError({ message: `This chunk is ${expected} bytes` }));
      }
      const index = offset / chunkSize;
      yield* this.storageRepository.write(
        videoChunkPath(video.id, index),
        Buffer.from(body.buffer, body.byteOffset, body.byteLength),
      );
      const last = offset + expected === size;
      const advanced = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const updated = yield* this.mediaRepository.advanceUpload(video.id, offset, expected, trx);
          if (!updated || !last) {
            return updated;
          }
          const pending = yield* this.mediaRepository.update(video.id, { status: 'pending' }, trx);
          yield* this.jobRepository.queue(
            {
              name: JobName.ActivityVideoIngest,
              data: {
                videoId: video.id,
                parts: Array.from({ length: videoChunkCount(size, chunkSize) }, (_, part) =>
                  videoChunkPath(video.id, part),
                ),
              },
            },
            { transaction: trx },
          );
          return pending;
        }),
      );
      // Another request stored this chunk first; answer with the upload as it is now.
      const current = advanced ?? (yield* this.mediaRepository.getById(video.id)) ?? video;
      return this.toUploadDto(current, []);
    });
  }

  /**
  A video staged by a takeout, which becomes a video of the activity and is queued for conversion. The same video
  added again to the same activity is the one it already has.
  */
  queueStaged(
    activityId: string,
    stage: IActivityImageStage,
    trx: KondisTransaction,
  ): Effect.Effect<ActivityImage | undefined, AppError> {
    return Effect.gen(this, function* () {
      const existing = yield* this.mediaRepository.getByActivityChecksum(activityId, stage.checksum, trx);
      if (existing && existing.status !== 'failed') {
        yield* this.jobRepository.queue(
          { name: JobName.FileDelete, data: { paths: [stage.storagePath] } },
          { transaction: trx },
        );
        return existing;
      }
      if (!this.enabled || stage.size === 0) {
        yield* this.jobRepository.queue(
          { name: JobName.FileDelete, data: { paths: [stage.storagePath] } },
          { transaction: trx },
        );
        return;
      }
      const video =
        existing ??
        (yield* this.mediaRepository.create(
          {
            activity_id: activityId,
            kind: 'video',
            checksum: stage.checksum,
            original_name: stage.originalName,
            caption: stage.caption?.trim() || null,
            sort_order: stage.sortOrder,
            status: 'pending',
            processing_version: IMAGE_PROCESSING_VERSION,
            upload_size: stage.size,
            upload_chunk_size: stage.size,
            upload_received: stage.size,
          },
          trx,
        ));
      if (existing) {
        yield* this.mediaRepository.update(
          video.id,
          { status: 'pending', error: null, upload_size: stage.size, upload_received: stage.size },
          trx,
        );
      }
      yield* this.jobRepository.queue(
        {
          name: JobName.ActivityVideoIngest,
          data: { videoId: video.id, parts: [stage.storagePath], imported: true },
        },
        { transaction: trx },
      );
      return video;
    });
  }

  /**
  Puts a video together from its parts, if it has any, and hands it to the video processor.
  */
  handleIngest({
    videoId,
    parts,
    resubmits = 0,
    imported,
  }: JobOf<JobName.ActivityVideoIngest>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const video = yield* this.mediaRepository.getById(videoId);
      if (!video) {
        if (parts?.length) {
          yield* this.deleteFiles(parts);
        }
        yield* this.deleteLeftovers(videoId);
        return JobStatus.Skipped;
      }
      const videos = this.videos;
      if (!videos) {
        yield* this.mediaRepository.update(videoId, { status: 'failed', error: 'This server does not process videos' });
        return JobStatus.Failed;
      }
      return yield* Effect.gen(this, function* () {
        let files = yield* this.mediaRepository.getFiles(videoId);
        if (parts?.length && files.every((file) => file.variant !== 'original')) {
          const assembled = yield* this.assemble(video, parts);
          if (!assembled) {
            return JobStatus.Skipped;
          }
          files = yield* this.mediaRepository.getFiles(videoId);
        }
        const original = files.find((file) => file.variant === 'original');
        if (!original) {
          return yield* Effect.fail(new JobError({ message: 'The video has no stored original' }));
        }
        if (parts?.length) {
          yield* this.deleteFiles(parts);
        }
        const source = yield* this.storageRepository.readStream(original.storage_path);
        const probe = yield* Effect.either(
          fromPromise(() => videos.submit(videoId, source.stream, source.size, imported)),
        );
        if (probe._tag === 'Left') {
          if (probe.left.cause instanceof UnsupportedVideoError) {
            yield* this.mediaRepository.update(videoId, {
              status: 'failed',
              error: probe.left.cause.message,
              progress: null,
            });
            return JobStatus.Failed;
          }
          return yield* Effect.fail(probe.left);
        }
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.mediaRepository.update(
              videoId,
              {
                status: 'processing',
                progress: 0,
                error: null,
                duration_ms: probe.right.durationMs,
                width: probe.right.width,
                height: probe.right.height,
              },
              trx,
            );
            yield* this.jobRepository.queue(
              { name: JobName.ActivityVideoCollect, data: { videoId, polls: 0, resubmits, imported } },
              { transaction: trx, delaySeconds: collectDelaySeconds(0, imported) },
            );
          }),
        );
        return JobStatus.Success;
      }).pipe(Effect.catchAllCause((cause) => this.markFailed(videoId, cause)));
    });
  }

  /**
  Asks the video processor how a conversion is going. A finished one is stored and the video becomes ready; one
  that is still going is asked about again later.
  */
  handleCollect({
    videoId,
    polls,
    resubmits = 0,
    imported,
  }: JobOf<JobName.ActivityVideoCollect>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const videos = this.videos;
      const video = yield* this.mediaRepository.getById(videoId);
      if (!video || !videos) {
        if (videos) {
          yield* Effect.ignore(fromPromise(() => videos.remove(videoId)));
        }
        if (!video) {
          yield* this.deleteLeftovers(videoId);
        }
        return JobStatus.Skipped;
      }
      return yield* Effect.gen(this, function* () {
        const task: VideoTask | undefined = yield* fromPromise(() => videos.status(videoId));
        if (!task) {
          if (resubmits >= RESUBMIT_LIMIT) {
            yield* this.mediaRepository.update(videoId, {
              status: 'failed',
              progress: null,
              error: 'The video processor lost the video too many times',
            });
            return JobStatus.Failed;
          }
          // The processor restarted and lost the video: hand it over again from the stored original.
          yield* this.jobRepository.queue({
            name: JobName.ActivityVideoIngest,
            data: { videoId, resubmits: resubmits + 1, imported },
          });
          return JobStatus.Success;
        }
        if (task.state === 'failed') {
          yield* this.mediaRepository.update(videoId, { status: 'failed', progress: null, error: task.error });
          yield* Effect.ignore(fromPromise(() => videos.remove(videoId)));
          return JobStatus.Failed;
        }
        if (task.state === 'queued' || task.state === 'running') {
          if (polls >= COLLECT_POLL_LIMIT) {
            yield* this.mediaRepository.update(videoId, {
              status: 'failed',
              progress: null,
              error: 'Converting the video took too long',
            });
            yield* Effect.ignore(fromPromise(() => videos.remove(videoId)));
            return JobStatus.Failed;
          }
          yield* inTransaction(this.databaseRepository, (trx) =>
            Effect.gen(this, function* () {
              // An earlier question the processor could not answer marked the video as failed.
              const resumed = video.status === 'failed';
              if (resumed || (task.progress !== null && task.progress !== video.progress)) {
                yield* this.mediaRepository.update(
                  videoId,
                  { progress: task.progress, ...(resumed && { status: 'processing', error: null }) },
                  trx,
                );
              }
              yield* this.jobRepository.queue(
                { name: JobName.ActivityVideoCollect, data: { videoId, polls: polls + 1, resubmits, imported } },
                { transaction: trx, delaySeconds: collectDelaySeconds(polls + 1, imported) },
              );
            }),
          );
          return JobStatus.Success;
        }
        if (task.state !== 'done') {
          return JobStatus.Skipped;
        }
        const { result } = task;
        const stored = yield* Effect.forEach(
          ['video', 'preview', 'thumbnail'] as const,
          (part) =>
            Effect.gen(this, function* () {
              const path = this.storageRepository.buildImagePath(videoId, part, OUTPUT_EXTENSIONS[part]);
              const output = yield* fromPromise(() => videos.output(videoId, part));
              yield* this.storageRepository.writeStream(path, output.stream, output.size);
              const described = result.parts[part];
              return {
                image_id: videoId,
                variant: part,
                storage_path: path,
                mime_type: described.mimeType,
                byte_size: output.size,
                width: described.width || null,
                height: described.height || null,
              } satisfies NewActivityImageFile;
            }),
          // The video is one large stream; the two pictures are small.
          { concurrency: 1 },
        );
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.mediaRepository.upsertFiles(stored, trx);
            yield* this.mediaRepository.update(
              videoId,
              {
                status: 'ready',
                progress: null,
                error: null,
                duration_ms: result.durationMs,
                width: result.width,
                height: result.height,
              },
              trx,
            );
          }),
        );
        yield* Effect.ignore(fromPromise(() => videos.remove(videoId)));
        yield* this.announceReady(video);
        return JobStatus.Success;
      }).pipe(Effect.catchAllCause((cause) => this.markFailed(videoId, cause)));
    });
  }

  /*
  Joins the parts of a video into its original and records it. A video that turns out to be one the activity
  already has is deleted, and the result is then false. One that failed before makes way for the new upload.
  */
  private assemble(video: ActivityImage, parts: string[]): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      const size = video.upload_size;
      if (!size) {
        return yield* Effect.fail(new JobError({ message: 'The size of the video is not known' }));
      }
      const extension = fileExtension(video.original_name);
      const mimeType = VIDEO_MIME_TYPES[extension] ?? 'application/octet-stream';
      const path = this.storageRepository.buildImagePath(video.id, 'original', extension || '.bin');
      const hash = sha256Stream();
      const joined = concatStreams(parts.length, async (index) => {
        const { stream } = await this.rawStorage.readStream(parts[index]);
        return stream;
      });
      yield* this.storageRepository.writeStream(path, joined.pipeThrough(hash.stream), size);
      const checksum = hash.digest();
      const same = yield* this.mediaRepository.getByActivityChecksum(video.activity_id, checksum);
      const failed = same && same.id !== video.id && same.status === 'failed' ? same : undefined;
      if (same && same.id !== video.id && !failed) {
        yield* this.mediaRepository.delete(video.id);
        yield* this.deleteFiles([path, ...parts]);
        return false;
      }
      const failedFiles = failed ? yield* this.mediaRepository.getFiles(failed.id) : [];
      yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          if (failed) {
            yield* this.mediaRepository.delete(failed.id, trx);
            const paths = [...failedFiles.map((file) => file.storage_path), ...uploadChunkPaths(failed)];
            if (paths.length > 0) {
              yield* this.jobRepository.queue({ name: JobName.FileDelete, data: { paths } }, { transaction: trx });
            }
          }
          yield* this.mediaRepository.upsertFile(
            {
              image_id: video.id,
              variant: 'original',
              storage_path: path,
              mime_type: mimeType,
              byte_size: size,
              width: null,
              height: null,
            },
            trx,
          );
          yield* this.mediaRepository.update(video.id, { checksum, mime_type: mimeType, byte_size: size }, trx);
        }),
      );
      return true;
    });
  }

  private markFailed<E>(videoId: string, cause: Cause.Cause<E>): Effect.Effect<never, E> {
    return Effect.gen(this, function* () {
      yield* Effect.ignore(
        this.mediaRepository.update(videoId, { status: 'failed', progress: null, error: describe(squashCause(cause)) }),
      );
      // The job may have failed because the video was deleted, and may not get another try.
      yield* Effect.ignore(this.deleteLeftovers(videoId));
      return yield* Effect.failCause(cause);
    });
  }

  /*
  Deletes what a job stored of a video that was deleted meanwhile, which whoever deleted it could not know about.
  Only the database's answer that the video is gone leads to that. An error never does, since a video whose job
  failed can still be there. Every path holds the video's id, so none can be another video's.
  */
  private deleteLeftovers(videoId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      if (!VIDEO_ID.test(videoId) || (yield* this.mediaRepository.exists(videoId))) {
        return;
      }
      const paths = [
        ...ORIGINAL_EXTENSIONS.map((extension) =>
          this.storageRepository.buildImagePath(videoId, 'original', extension),
        ),
        ...Object.entries(OUTPUT_EXTENSIONS).map(([part, extension]) =>
          this.storageRepository.buildImagePath(videoId, part as VideoOutputPart, extension),
        ),
      ];
      yield* Effect.forEach(paths, (path) => this.storageRepository.delete(path), { concurrency: 8, discard: true });
    });
  }

  private deleteFiles(paths: string[]) {
    return Effect.forEach(paths, (path) => Effect.ignore(this.storageRepository.delete(path)), {
      concurrency: 8,
      discard: true,
    });
  }

  private ownVideo(activityId: string, videoId: string, userId: string): Effect.Effect<ActivityImage, AppError> {
    return Effect.gen(this, function* () {
      const video = yield* this.mediaRepository.getById(videoId, userId);
      if (!video || video.activity_id !== activityId || video.kind !== 'video') {
        return yield* Effect.fail(new NotFoundError({ message: `Video ${videoId} does not exist` }));
      }
      return video;
    });
  }

  // Open activity screens reload on this, which shows them the new video. It is ready whether or not they hear.
  private announceReady(video: Pick<ActivityImage, 'id' | 'activity_id'>) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(video.activity_id);
      if (activity) {
        yield* this.eventRepository.emit('ActivityUpdate', toActivityDto(activity));
      }
    }).pipe(
      Effect.catchAllCause((cause) =>
        Effect.sync(() =>
          this.logger.warn(`Could not announce the ready video ${video.id}: ${String(squashCause(cause))}`),
        ),
      ),
    );
  }

  private toUploadDto(video: ActivityImage, files: ActivityImageFile[]): ActivityVideoUploadDto {
    const size = video.upload_size ?? 1;
    return {
      video: toActivityMediaDto(video, files),
      upload: {
        size,
        received: video.status === 'uploading' ? (video.upload_received ?? 0) : size,
        chunkSize: video.upload_chunk_size ?? UPLOAD_LIMITS.videoChunkBytes,
      },
    };
  }
}
