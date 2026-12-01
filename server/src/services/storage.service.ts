import { Effect } from 'effect';
import { fromPromise } from 'src/effect';
import { JobName, JobStatus } from 'src/enum';
import { BaseService } from 'src/services/base.service';
import { JobOf } from 'src/types/jobs';

const TEMPORARY_FILE_RETENTION_MS = 24 * 60 * 60 * 1000;

export class StorageService extends BaseService {
  handleFileDelete({ paths }: JobOf<JobName.FileDelete>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      for (const path of paths) {
        yield* fromPromise(() => this.storageRepository.delete(path));
        this.logger.log(`Deleted file ${path}`);
      }

      return JobStatus.Success;
    });
  }

  handleTemporaryFileCleanup(): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const cutoff = new Date(Date.now() - TEMPORARY_FILE_RETENTION_MS);
      const referenced = yield* fromPromise(() => this.jobRepository.getReferencedTemporaryPaths());
      const deleted = yield* fromPromise(() =>
        this.storageRepository.deleteTemporaryFilesOlderThan(cutoff, referenced),
      );
      this.logger.log(`Deleted ${deleted.length} expired temporary file(s)`);

      return JobStatus.Success;
    });
  }
}
