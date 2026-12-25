import { Effect } from 'effect';
import type { JobRepository } from 'src/contracts/job.repository';
import { inTransaction, type TransactionRepository } from 'src/contracts/transaction.repository';
import type { NewUpload, Upload } from 'src/db/schema';
import { effectRepository, type EffectRepository } from 'src/effect';
import { JobName } from 'src/enum';
import type { AppError } from 'src/errors';
import type { UploadRepository } from 'src/repositories/upload.repository';
import { linkUploadRequest } from 'src/services/activity-upload-request';
import type { KondisTransaction } from 'src/types';
import type { JobItem, JobOf } from 'src/types/jobs';

export type RegisterActivityUploadInput = Pick<
  NewUpload,
  'checksum' | 'original_name' | 'byte_size' | 'storage_path' | 'user_id'
> &
  Partial<Pick<NewUpload, 'id' | 'source'>> &
  Partial<Omit<JobOf<JobName.ActivityParse>, 'id'>>;

export type RegisterActivityUploadResult = {
  upload: Upload;
  created: boolean;
};

/**
The job that turns an upload into an activity, carrying only what is known about it.
*/
export const activityParseJob = (
  id: string,
  options: Omit<JobOf<JobName.ActivityParse>, 'id'>,
): JobItem & { name: JobName.ActivityParse } => {
  const { images, takeoutImportId, takeoutItemKey, activityName, activityDescription, activitySport, activityTags } =
    options;
  return {
    name: JobName.ActivityParse,
    data: {
      id,
      ...(images?.length && { images }),
      ...(takeoutImportId && { takeoutImportId }),
      ...(takeoutItemKey && { takeoutItemKey }),
      ...(activityName && { activityName }),
      ...(activityDescription && { activityDescription }),
      ...(activitySport && { activitySport }),
      ...(activityTags?.length && { activityTags }),
    },
  };
};

/*
 * Shared database finalization for every activity-file ingestion adapter.
 */
export class ActivityUploadService {
  private readonly uploads: EffectRepository<UploadRepository>;
  private readonly jobs: EffectRepository<JobRepository>;

  constructor(uploads: UploadRepository, jobs: JobRepository) {
    this.uploads = effectRepository(uploads);
    this.jobs = effectRepository(jobs);
  }

  findExisting(userId: string, checksum: string, transaction?: KondisTransaction) {
    return this.uploads.getByChecksum(checksum, userId, transaction);
  }

  /**
  Parse an upload that has no activity again if its parsing failed, because the user added the same file once more.
  `restore` puts the file back at the path it is given: that it was missing may be why the parsing failed. False
  means that the upload has not failed, so the added file is a plain duplicate.

  An earlier parse of the upload may still be waiting to be tried again. The new job is then dropped and that one
  does the work, so nothing may wait for the new job in particular, such as the item of an import.
  */
  retryFailed(
    transactions: TransactionRepository,
    uploadId: string,
    uploadRequestId: string | undefined,
    restore: (storagePath: string) => Effect.Effect<void, AppError>,
    options: Omit<JobOf<JobName.ActivityParse>, 'id' | 'force' | 'takeoutItemKey'>,
  ): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      const upload = yield* this.uploads.getById(uploadId);
      if (upload?.status !== 'failed') {
        return false;
      }
      yield* restore(upload.storage_path);
      return yield* inTransaction(transactions, (transaction) =>
        Effect.gen(this, function* () {
          if (!(yield* this.uploads.retryFailed(uploadId, transaction))) {
            return false;
          }
          // The request makes the activity, as one with a new file does. Linked any earlier, it would show as failed.
          yield* linkUploadRequest(this.uploads, uploadRequestId, uploadId, true, transaction);
          yield* this.jobs.queue(activityParseJob(uploadId, options), { transaction });
          return true;
        }),
      );
    });
  }

  registerInTransaction(
    input: RegisterActivityUploadInput,
    transaction: KondisTransaction,
  ): Effect.Effect<RegisterActivityUploadResult, AppError> {
    return Effect.gen(this, function* () {
      const {
        activityName,
        activityDescription,
        activitySport,
        activityTags,
        takeoutImportId,
        takeoutItemKey,
        images,
        ...upload
      } = input;
      const created = yield* this.uploads.createIfAbsent(upload, transaction);
      if (!created) {
        const existing = yield* this.uploads.getByChecksum(input.checksum, input.user_id, transaction);
        if (!existing) {
          return yield* Effect.die(new Error('Concurrent activity upload disappeared before it could be reused'));
        }
        return { upload: existing, created: false };
      }
      yield* this.jobs.queue(
        activityParseJob(created.id, {
          activityName,
          activityDescription,
          activitySport,
          activityTags,
          takeoutImportId,
          takeoutItemKey,
          images,
        }),
        { transaction },
      );
      return { upload: created, created: true };
    });
  }
}
