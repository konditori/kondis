import { Effect } from 'effect';

import type { JobName, JobStatus } from 'src/enum';
import { JobError, type AppError } from 'src/errors';
import { StorageService } from 'src/services/storage.service';
import type { JobOf } from 'src/types/jobs';

/**
The storage jobs of the cloud Node processor, which has a disk of its own while the Worker keeps files in R2.
*/
export class CloudNodeStorageService extends StorageService {
  // Deleting a file that is not on the disk counts as done elsewhere. Here it would leave the file in R2 for good.
  override handleFileDelete(job: JobOf<JobName.FileDelete>): Effect.Effect<JobStatus, AppError> {
    return Effect.forEach(job.paths, (path) => Effect.isSuccess(this.storageRepository.open(path))).pipe(
      Effect.flatMap((found) =>
        found.some(Boolean)
          ? super.handleFileDelete(job)
          : Effect.fail(
              new JobError({
                message: `The cloud Node processor cannot delete files in R2: ${job.paths.join(', ')}`,
              }),
            ),
      ),
    );
  }
}
