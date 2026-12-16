import { Effect } from 'effect';

import type { JobRepository } from 'src/contracts/job.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { inTransaction } from 'src/contracts/transaction.repository';
import type { ActivityUploadDto, ActivityUploadFieldsDto, ActivityUploadResponseDto } from 'src/dtos/upload.dto';
import type { EffectRepository } from 'src/effect';
import { squashCause } from 'src/effect';
import { JobName } from 'src/enum';
import { NotFoundError, type AppError } from 'src/errors';
import type { UploadRepository, UploadRequestView } from 'src/repositories/upload.repository';
import type { KondisTransaction } from 'src/types';
import type { IActivityUploadJob } from 'src/types/jobs';
import type { ActivityUploadStatus } from 'src/types/uploads';

// Parser errors are short. Anything longer is a stack or a dump that a client cannot act on.
const MAX_ERROR_LENGTH = 1000;

const clientError = (error: string | null): string | null =>
  error === null ? null : error.length > MAX_ERROR_LENGTH ? `${error.slice(0, MAX_ERROR_LENGTH)}…` : error;

const statusOf = (view: UploadRequestView): { status: ActivityUploadStatus; error: string | null } => {
  switch (view.status) {
    case 'queued': {
      return { status: 'queued', error: null };
    }
    case 'failed': {
      return { status: 'failed', error: view.error };
    }
    case 'accepted':
    case 'duplicate': {
      if (view.upload_status === 'failed') {
        return { status: 'failed', error: view.upload_error };
      }
      // A parsed upload, or one the user has since deleted together with its activity.
      if (view.upload_status === 'parsed' || view.upload_id === null) {
        return { status: view.status === 'duplicate' ? 'duplicate' : 'parsed', error: null };
      }
      return { status: 'processing', error: null };
    }
  }
};

export const toActivityUploadDto = (view: UploadRequestView): ActivityUploadDto => {
  const { status, error } = statusOf(view);
  return {
    uploadId: view.id,
    status,
    error: clientError(error),
    activityId: view.activity_id,
    externalId: view.external_id,
    source: view.source,
    byteSize: Number(view.byte_size),
    createdAt: new Date(view.created_at).toISOString(),
  };
};

export type ActivityUploadSubmission = { created: boolean; upload: ActivityUploadResponseDto };

export type StagedActivityFile = {
  originalName: string;
  byteSize: number;
  storagePath: string;
  checksum?: string;
};

type RequestDependencies = {
  uploads: EffectRepository<UploadRepository>;
  jobs: EffectRepository<JobRepository>;
  transactions: TransactionRepository;
};

const replay = (view: UploadRequestView): ActivityUploadSubmission => ({
  created: false,
  upload: { ...toActivityUploadDto(view), queued: false },
});

/**
The earlier request with this external id, if the user sent one.
*/
export const findReplay = (
  { uploads }: Pick<RequestDependencies, 'uploads'>,
  userId: string,
  externalId: string | undefined,
): Effect.Effect<ActivityUploadSubmission | undefined, AppError> =>
  Effect.gen(function* () {
    if (!externalId) {
      return;
    }
    const existing = yield* uploads.getRequestByExternalId(externalId, userId);
    return existing && replay(existing);
  });

/**
Record an upload request for a staged file and queue the job that reads it, in one transaction. A concurrent
request with the same external id wins the insert; this one then returns that request and leaves the staged file
for the caller to discard.
*/
export const queueUploadRequest = (
  { uploads, jobs, transactions }: RequestDependencies,
  userId: string,
  file: StagedActivityFile,
  fields: ActivityUploadFieldsDto,
): Effect.Effect<ActivityUploadSubmission, AppError> =>
  Effect.gen(function* () {
    const id = crypto.randomUUID();
    const created = yield* inTransaction(transactions, (transaction: KondisTransaction) =>
      Effect.gen(function* () {
        const inserted = yield* uploads.createRequest(
          {
            id,
            user_id: userId,
            external_id: fields.externalId ?? null,
            source: fields.source ?? null,
            original_name: file.originalName,
            byte_size: file.byteSize,
          },
          transaction,
        );
        if (!inserted) {
          return false;
        }
        const data: IActivityUploadJob = {
          userId,
          originalName: file.originalName,
          storagePath: file.storagePath,
          uploadRequestId: id,
          ...(file.checksum && { checksum: file.checksum }),
          ...(fields.source && { source: fields.source }),
          ...(fields.name && { activityName: fields.name }),
          ...(fields.description && { activityDescription: fields.description }),
          ...(fields.sport && { activitySport: fields.sport }),
        };
        yield* jobs.queue({ name: JobName.ActivityUpload, data }, { transaction });
        return true;
      }),
    );
    if (!created) {
      const existing = yield* uploads.getRequestByExternalId(fields.externalId!, userId);
      if (!existing) {
        return yield* Effect.die(new Error('A conflicting upload request disappeared before it could be returned'));
      }
      return replay(existing);
    }
    const view = yield* uploads.getRequest(id, userId);
    if (!view) {
      return yield* Effect.die(new Error(`Upload request ${id} disappeared immediately after it was created`));
    }
    return { created: true, upload: { ...toActivityUploadDto(view), queued: true } };
  });

export const getUploadRequest = (
  uploads: EffectRepository<UploadRepository>,
  id: string,
  userId: string,
): Effect.Effect<ActivityUploadDto, AppError> =>
  Effect.gen(function* () {
    const view = yield* uploads.getRequest(id, userId);
    if (!view) {
      return yield* Effect.fail(new NotFoundError({ message: 'Upload not found' }));
    }
    return toActivityUploadDto(view);
  });

export const findUploadRequests = (
  uploads: EffectRepository<UploadRepository>,
  externalId: string,
  userId: string,
): Effect.Effect<ActivityUploadDto[], AppError> =>
  Effect.map(uploads.getRequestByExternalId(externalId, userId), (view) => (view ? [toActivityUploadDto(view)] : []));

/**
Point the request at the upload that holds its bytes. A request whose own upload already exists is a retried job,
not a duplicate.
*/
export const linkUploadRequest = (
  uploads: EffectRepository<UploadRepository>,
  requestId: string | undefined,
  uploadId: string,
  created: boolean,
  transaction?: KondisTransaction,
): Effect.Effect<void, AppError> =>
  requestId
    ? uploads.setRequestState(
        requestId,
        { status: created || uploadId === requestId ? 'accepted' : 'duplicate', uploadId },
        transaction,
      )
    : Effect.void;

/**
Mark a still-queued request failed when its job fails, then fail the job as before so it can retry.
*/
export const failUploadRequestOnError = <A>(
  uploads: EffectRepository<UploadRepository>,
  requestId: string | undefined,
  work: Effect.Effect<A, AppError>,
): Effect.Effect<A, AppError> =>
  requestId
    ? work.pipe(
        Effect.tapErrorCause((cause) => {
          const error = squashCause(cause);
          return Effect.ignore(uploads.failRequest(requestId, error instanceof Error ? error.message : String(error)));
        }),
      )
    : work;
