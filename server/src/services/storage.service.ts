import { Effect } from 'effect';
import { JobName, JobStatus } from 'src/enum';
import type { AppError } from 'src/errors';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import { TakeoutArchiveService } from 'src/services/takeout-archive.service';
import { JobOf } from 'src/types/jobs';
import { uploadChunkPaths } from 'src/utils/activity-media';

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

      return JobStatus.Success;
    });
  }

  // Video uploads with no chunk for three days, with the chunks they received.
  private deleteAbandonedVideoUploads(now = new Date()): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const abandoned = yield* this.mediaRepository.listAbandonedUploads(
        new Date(now.getTime() - VIDEO_UPLOAD_RETENTION_MS),
      );
      for (const video of abandoned) {
        yield* this.mediaRepository.delete(video.id);
        for (const path of uploadChunkPaths(video)) {
          yield* Effect.ignore(this.storageRepository.delete(path));
        }
      }
      return abandoned.length;
    });
  }
}
