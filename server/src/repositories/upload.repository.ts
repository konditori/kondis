import { NewUpload, NewUploadRequest, Upload, UploadRequest, UploadStatus } from 'src/db/schema';
import type { KondisDatabase, KondisExecutor, ManualActivitySignature, UploadPageOptions } from 'src/types';
import type { UploadRequestState } from 'src/types/uploads';

/**
An upload request joined with the upload that holds its bytes and the activity parsed from it.
*/
export type UploadRequestView = Pick<
  UploadRequest,
  'id' | 'upload_id' | 'external_id' | 'source' | 'original_name' | 'byte_size' | 'status' | 'error' | 'created_at'
> & {
  upload_status: UploadStatus | null;
  upload_error: string | null;
  activity_id: string | null;
};

export class UploadRepository {
  constructor(private readonly db: KondisDatabase) {}

  create(upload: NewUpload, executor: KondisExecutor = this.db): Promise<Upload> {
    return executor.insertInto('upload').values(upload).returningAll().executeTakeFirstOrThrow();
  }

  async createMany(uploads: readonly NewUpload[], executor: KondisExecutor = this.db): Promise<void> {
    if (uploads.length > 0) {
      await executor.insertInto('upload').values(uploads).execute();
    }
  }

  createIfAbsent(upload: NewUpload, executor: KondisExecutor = this.db): Promise<Upload | undefined> {
    return executor
      .insertInto('upload')
      .values(upload)
      .onConflict((conflict) => conflict.columns(['user_id', 'checksum']).doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  getById(id: string): Promise<Upload | undefined> {
    return this.db.selectFrom('upload').selectAll().where('id', '=', id).executeTakeFirst();
  }

  getByChecksum(checksum: string, userId?: string, executor: KondisExecutor = this.db): Promise<Upload | undefined> {
    let query = executor.selectFrom('upload').selectAll().where('checksum', '=', checksum);
    if (userId) {
      query = query.where('user_id', '=', userId);
    }
    return query.executeTakeFirst();
  }

  /**
  Which of these files the user already has.
  */
  async existingChecksums(checksums: readonly string[], userId: string): Promise<Set<string>> {
    if (checksums.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .selectFrom('upload')
      .select('checksum')
      .where('user_id', '=', userId)
      .where('checksum', 'in', [...checksums])
      .execute();
    return new Set(rows.map(({ checksum }) => checksum));
  }

  getByActivityId(activityId: string, userId: string): Promise<Upload | undefined> {
    return this.db
      .selectFrom('upload')
      .innerJoin('activity', 'activity.upload_id', 'upload.id')
      .selectAll('upload')
      .where('activity.id', '=', activityId)
      .where('upload.user_id', '=', userId)
      .executeTakeFirst();
  }

  async hasManualActivity(signature: ManualActivitySignature, userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('upload')
      .innerJoin('activity', 'activity.upload_id', 'upload.id')
      .innerJoin('activity_metric', 'activity_metric.activity_id', 'activity.id')
      .select('upload.id')
      .where('upload.user_id', '=', userId)
      .where('upload.original_name', '=', 'Strava manual activity')
      .where('activity.started_at', '=', signature.startedAt)
      .where('activity.sport', '=', signature.sport)
      .where('activity_metric.elapsed_time', '=', signature.elapsedTime)
      .executeTakeFirst();
    return row !== undefined;
  }

  async setStatus(id: string, status: UploadStatus, error: string | null = null): Promise<void> {
    await this.db.updateTable('upload').set({ status, error }).where('id', '=', id).execute();
  }

  /**
  Make a failed upload wait for its parse once more. False means that it is not, or no longer, a failed one.
  */
  async retryFailed(id: string, executor: KondisExecutor = this.db): Promise<boolean> {
    const retried = await executor
      .updateTable('upload')
      .set({ status: 'pending', error: null })
      .where('id', '=', id)
      .where('status', '=', 'failed')
      .returning('id')
      .executeTakeFirst();
    return retried !== undefined;
  }

  /**
  Record that a file could not be read, unless its parse got to an end before.
  */
  async failPending(id: string, error: string): Promise<void> {
    await this.db
      .updateTable('upload')
      .set({ status: 'failed', error })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .execute();
  }

  async delete(id: string, executor: KondisExecutor = this.db): Promise<void> {
    await executor.deleteFrom('upload').where('id', '=', id).execute();
  }

  /**
  A page of the uploads to parse. Those without a file, such as manual activities and strength workouts, have nothing
  to parse.
  */
  async getIdsToParse({ force, after, limit }: UploadPageOptions): Promise<string[]> {
    let query = this.db
      .selectFrom('upload')
      .select('upload.id')
      .where('upload.storage_path', '!=', '')
      .orderBy('upload.id')
      .limit(limit);

    if (after) {
      query = query.where('upload.id', '>', after);
    }

    if (!force) {
      // Anything that never became an activity: a parse that failed, or one that was never run.
      query = query.where(({ not, exists, selectFrom }) =>
        not(exists(selectFrom('activity').select('activity.id').whereRef('activity.upload_id', '=', 'upload.id'))),
      );
    }

    const rows = await query.execute();
    return rows.map(({ id }) => id);
  }

  /**
  Insert a request unless the user already has one with the same external id. False means that one exists.
  */
  async createRequest(request: NewUploadRequest, executor: KondisExecutor = this.db): Promise<boolean> {
    const created = await executor
      .insertInto('upload_request')
      .values(request)
      .onConflict((conflict) =>
        conflict.columns(['user_id', 'external_id']).where('external_id', 'is not', null).doNothing(),
      )
      .returning('id')
      .executeTakeFirst();
    return created !== undefined;
  }

  async setRequestState(
    id: string,
    state: { status: UploadRequestState; uploadId?: string | null; error?: string | null },
    executor: KondisExecutor = this.db,
  ): Promise<void> {
    await executor
      .updateTable('upload_request')
      .set({
        status: state.status,
        error: state.error ?? null,
        ...(state.uploadId !== undefined && { upload_id: state.uploadId }),
      })
      .where('id', '=', id)
      .execute();
  }

  /**
  Record a job error, unless the job already linked the request to an upload before it failed.
  */
  async failRequest(id: string, error: string): Promise<void> {
    await this.db
      .updateTable('upload_request')
      .set({ status: 'failed', error })
      .where('id', '=', id)
      .where('status', '=', 'queued')
      .execute();
  }

  getRequest(id: string, userId: string): Promise<UploadRequestView | undefined> {
    return this.selectRequests(userId).where('upload_request.id', '=', id).executeTakeFirst();
  }

  getRequestByExternalId(externalId: string, userId: string): Promise<UploadRequestView | undefined> {
    return this.selectRequests(userId).where('upload_request.external_id', '=', externalId).executeTakeFirst();
  }

  private selectRequests(userId: string) {
    return this.db
      .selectFrom('upload_request')
      .leftJoin('upload', 'upload.id', 'upload_request.upload_id')
      .leftJoin('activity', 'activity.upload_id', 'upload_request.upload_id')
      .select([
        'upload_request.id',
        'upload_request.upload_id',
        'upload_request.external_id',
        'upload_request.source',
        'upload_request.original_name',
        'upload_request.byte_size',
        'upload_request.status',
        'upload_request.error',
        'upload_request.created_at',
        'upload.status as upload_status',
        'upload.error as upload_error',
        'activity.id as activity_id',
      ])
      .where('upload_request.user_id', '=', userId);
  }
}
