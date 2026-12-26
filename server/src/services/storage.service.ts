import { Effect } from 'effect';
import { inTransaction } from 'src/contracts/transaction.repository';
import { JobName, JobStatus } from 'src/enum';
import type { AppError } from 'src/errors';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import { TakeoutArchiveService } from 'src/services/takeout-archive.service';
import { JobItem, JobOf } from 'src/types/jobs';
import { uploadChunkPaths } from 'src/utils/activity-media';
import { smallAvatarPath } from 'src/utils/avatar';

// A video upload with no chunk for this long is abandoned.
export const VIDEO_UPLOAD_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

const TEMPORARY_FILE_RETENTION_MS = 24 * 60 * 60 * 1000;

export class StorageService extends BaseService {
  private readonly takeouts: TakeoutArchiveService;

  constructor(deps: BaseServiceDeps) {
    super(deps);
    this.takeouts = new TakeoutArchiveService(deps);
  }

  handleFileDelete({ paths }: JobOf<JobName.FileDelete>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      for (const path of paths) {
        yield* this.storageRepository.delete(path);
        this.logger.log(`Deleted file ${path}`);
      }

      return JobStatus.Success;
    });
  }

  handleTemporaryFileCleanup(): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const cutoff = new Date(Date.now() - TEMPORARY_FILE_RETENTION_MS);
      const referenced = yield* this.jobRepository.getReferencedTemporaryPaths();
      const deleted = yield* this.storageRepository.deleteTemporaryFilesOlderThan(cutoff, referenced);
      this.logger.log(`Deleted ${deleted.length} expired temporary file(s)`);
      const archives = yield* this.takeouts.releaseArchives();
      if (archives > 0) {
        this.logger.log(`Deleted the chunks of ${archives} takeout archive(s)`);
      }
      const videos = yield* this.deleteAbandonedVideoUploads();
      if (videos > 0) {
        this.logger.log(`Deleted ${videos} abandoned video upload(s)`);
      }
      const avatars = yield* this.queueSmallAvatars();
      if (avatars > 0) {
        this.logger.log(`Queued ${avatars} profile picture(s) that have no small copy`);
      }

      return JobStatus.Success;
    });
  }

  // Profile pictures from before there were small copies, and those whose copy could not be made or was not restored.
  private queueSmallAvatars(): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const avatars = yield* this.userRepository.listAvatars();
      if (avatars.length === 0) {
        return 0;
      }
      const stored = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = yield* this.storageRepository.list('avatars/', cursor);
        for (const { path } of page.objects) {
          stored.add(path);
        }
        cursor = page.cursor;
      } while (cursor);
      const jobs: JobItem[] = avatars
        .filter((avatar) => {
          const smallPath = smallAvatarPath(avatar);
          return smallPath && stored.has(avatar.avatar_path!) && !stored.has(smallPath);
        })
        .map(({ id }) => ({ name: JobName.UserAvatarUpload, data: { userId: id } }));
      yield* this.jobRepository.queueAll(jobs);
      return jobs.length;
    });
  }

  // Video uploads with no chunk for three days, with the chunks they received.
  private deleteAbandonedVideoUploads(now = new Date()): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const abandoned = yield* this.mediaRepository.listAbandonedUploads(
        new Date(now.getTime() - VIDEO_UPLOAD_RETENTION_MS),
      );
      for (const video of abandoned) {
        // Once the row is gone nothing else knows the chunks, so a job deletes them and tries again if it cannot.
        yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            yield* this.mediaRepository.delete(video.id, trx);
            yield* this.jobRepository.queue(
              { name: JobName.FileDelete, data: { paths: uploadChunkPaths(video) } },
              { transaction: trx },
            );
          }),
        );
      }
      return abandoned.length;
    });
  }
}
