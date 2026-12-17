import { sql } from 'kysely';

import {
  ImportProgressStatus as ImportProgressStatusEnum,
  TakeoutImportItemKind,
  TakeoutImportItemStatus,
  TakeoutImportItemTerminalStatus,
  type TakeoutSource,
} from 'src/enum';
import type {
  ImportProgress,
  ImportProgressStatus,
  ItemTransition,
  KondisDatabase,
  KondisTransaction,
  TakeoutArchive,
  TakeoutImportFailure,
  TakeoutImportItem,
} from 'src/types';
import type { IActivityImageStage } from 'src/types/jobs';

// Enough to explain a failure; anything longer is noise such as a proxy's error page.
export const TAKEOUT_ITEM_ERROR_LENGTH = 4096;
const TAKEOUT_FAILURE_LIST_LIMIT = 50;

const terminalItemStates: Set<TakeoutImportItemStatus> = new Set([
  TakeoutImportItemStatus.Completed,
  TakeoutImportItemStatus.Failed,
  TakeoutImportItemStatus.Duplicate,
]);
const activeImportStates: Set<ImportProgressStatus> = new Set([
  ImportProgressStatusEnum.Cancelled,
  ImportProgressStatusEnum.Completed,
]);
const pendingItemStates: Set<TakeoutImportItemStatus> = new Set([
  TakeoutImportItemStatus.Pending,
  TakeoutImportItemStatus.Failed,
]);
const finishedImportStates = [
  ImportProgressStatusEnum.Completed,
  ImportProgressStatusEnum.Failed,
  ImportProgressStatusEnum.Cancelled,
] as const;
const progressColumns = [
  'id',
  'user_id',
  'source',
  'status',
  'total',
  'uploaded',
  'processed',
  'failed',
  'duplicates',
  'error',
  'archive_name',
  'archive_size',
  'archive_received',
  'archive_chunk_size',
  'archive_stored',
  'created_at',
  'updated_at',
] as const;

export type TakeoutChunkResult =
  | { outcome: 'stored'; progress: ImportProgress; complete: boolean }
  | { outcome: 'replayed'; progress: ImportProgress }
  | { outcome: 'conflict'; progress: ImportProgress }
  | { outcome: 'missing' };

export type StoredTakeoutArchive = { importId: string; size: number; chunkSize: number };

const isTerminal = (status: TakeoutImportItemStatus): boolean => terminalItemStates.has(status);

const toItemStatus = (status: TakeoutImportItemTerminalStatus): TakeoutImportItemStatus => {
  switch (status) {
    case TakeoutImportItemTerminalStatus.Completed: {
      return TakeoutImportItemStatus.Completed;
    }
    case TakeoutImportItemTerminalStatus.Failed: {
      return TakeoutImportItemStatus.Failed;
    }
    case TakeoutImportItemTerminalStatus.Duplicate: {
      return TakeoutImportItemStatus.Duplicate;
    }
  }
};

const transitionDeltas = (from: TakeoutImportItemStatus, to: TakeoutImportItemStatus): ItemTransition => ({
  uploaded: from === TakeoutImportItemStatus.Pending && to !== TakeoutImportItemStatus.Pending ? 1 : 0,
  processed: Number(isTerminal(to)) - Number(isTerminal(from)),
  failed: Number(to === TakeoutImportItemStatus.Failed) - Number(from === TakeoutImportItemStatus.Failed),
  duplicates: Number(to === TakeoutImportItemStatus.Duplicate) - Number(from === TakeoutImportItemStatus.Duplicate),
});

export class TakeoutRepository {
  constructor(private readonly db: KondisDatabase) {}

  async create(
    importId: string,
    userId: string,
    status: ImportProgressStatus = ImportProgressStatusEnum.Scanning,
  ): Promise<void> {
    await this.db.insertInto('takeout_import').values({ id: importId, user_id: userId, status }).execute();
  }

  async get(importId: string, userId: string): Promise<ImportProgress | undefined> {
    const progress = await this.db
      .selectFrom('takeout_import')
      .select(progressColumns)
      .where('id', '=', importId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return progress && this.toProgress(progress);
  }

  // The user's most recent imports from one source, newest first.
  async list(userId: string, source: TakeoutSource, limit: number): Promise<ImportProgress[]> {
    const rows = await this.db
      .selectFrom('takeout_import')
      .select(progressColumns)
      .where('user_id', '=', userId)
      .where('source', '=', source)
      .orderBy('created_at', 'desc')
      .orderBy('id')
      .limit(limit)
      .execute();
    return rows.map((row) => this.toProgress(row));
  }

  /**
  Start an import whose archive the client sends in chunks. Uploads from the same source the user left unfinished
  are cancelled; their chunks are returned so the caller can delete them.
  */
  async createArchive(
    importId: string,
    userId: string,
    source: TakeoutSource,
    archive: { name: string; size: number; chunkSize: number },
  ): Promise<StoredTakeoutArchive[]> {
    return this.db.transaction().execute(async (trx) => {
      const abandoned = await trx
        .updateTable('takeout_import')
        .set({ status: ImportProgressStatusEnum.Cancelled, archive_stored: false })
        .where('user_id', '=', userId)
        .where('source', '=', source)
        .where('status', '=', ImportProgressStatusEnum.Receiving)
        .returning(['id', 'archive_size', 'archive_chunk_size'])
        .execute();
      await trx
        .insertInto('takeout_import')
        .values({
          id: importId,
          user_id: userId,
          source,
          status: ImportProgressStatusEnum.Receiving,
          archive_name: archive.name,
          archive_size: archive.size,
          archive_chunk_size: archive.chunkSize,
          archive_stored: true,
        })
        .execute();
      return abandoned.flatMap((row) => this.storedArchive(row));
    });
  }

  /**
  Accept the chunk at `offset` when it is the next one: `store` writes it while the import row stays locked, so a
  resent chunk cannot be counted twice. The last chunk moves the import on to scanning.
  */
  async receiveChunk(
    importId: string,
    userId: string,
    offset: number,
    length: number,
    store: () => Promise<void>,
  ): Promise<TakeoutChunkResult> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('takeout_import')
        .select(progressColumns)
        .where('id', '=', importId)
        .where('user_id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!row || row.archive_size === null) {
        return { outcome: 'missing' } as const;
      }
      const progress = this.toProgress(row);
      const received = Number(row.archive_received);
      if (offset < received) {
        return { outcome: 'replayed', progress } as const;
      }
      if (progress.status !== ImportProgressStatusEnum.Receiving || offset > received) {
        return { outcome: 'conflict', progress } as const;
      }
      await store();
      const complete = received + length >= Number(row.archive_size);
      const updated = await trx
        .updateTable('takeout_import')
        .set({
          archive_received: received + length,
          ...(complete && { status: ImportProgressStatusEnum.Scanning }),
        })
        .where('id', '=', importId)
        .returning(progressColumns)
        .executeTakeFirstOrThrow();
      return { outcome: 'stored', progress: this.toProgress(updated), complete } as const;
    });
  }

  // Stop an import whose archive could not be read. Imports already finished keep their state.
  async fail(importId: string, error: string): Promise<void> {
    await this.db
      .updateTable('takeout_import')
      .set({ status: ImportProgressStatusEnum.Failed, error: error.slice(0, TAKEOUT_ITEM_ERROR_LENGTH) })
      .where('id', '=', importId)
      .where('status', 'not in', [...finishedImportStates])
      .execute();
  }

  async markArchiveDeleted(importId: string): Promise<void> {
    await this.db.updateTable('takeout_import').set({ archive_stored: false }).where('id', '=', importId).execute();
  }

  /**
  Archives whose chunks can go: those of finished imports, and uploads nobody has continued since `staleBefore`,
  which this also marks failed.
  */
  async releaseArchives(staleBefore: Date, failure: string): Promise<StoredTakeoutArchive[]> {
    await this.db
      .updateTable('takeout_import')
      .set({ status: ImportProgressStatusEnum.Failed, error: failure })
      .where('status', '=', ImportProgressStatusEnum.Receiving)
      .where('updated_at', '<', staleBefore)
      .execute();
    const rows = await this.db
      .selectFrom('takeout_import')
      .select(['id', 'archive_size', 'archive_chunk_size'])
      .where('archive_stored', '=', true)
      .where('status', 'in', [...finishedImportStates])
      .execute();
    return rows.flatMap((row) => this.storedArchive(row));
  }

  async registerItems(importId: string, userId: string, items: TakeoutImportItem[]): Promise<string[]> {
    return this.db.transaction().execute(async (trx) => {
      const importRecord = await this.lockImport(trx, importId, userId);
      if (!importRecord || activeImportStates.has(importRecord.status)) {
        return [];
      }

      await sql`
        WITH recovered AS (
          UPDATE takeout_import_item
          SET status = ${TakeoutImportItemStatus.Pending}, error = NULL
          WHERE import_id = ${importId}
            AND status = ${TakeoutImportItemStatus.Uploading}
          RETURNING 1
        )
        UPDATE takeout_import
        SET uploaded = GREATEST(0, uploaded - (SELECT count(*) FROM recovered))
        WHERE id = ${importId}
      `.execute(trx);

      const inserted =
        items.length === 0
          ? []
          : await trx
              .insertInto('takeout_import_item')
              .values(
                items.map((item) => ({
                  import_id: importId,
                  item_key: item.itemKey,
                  kind: item.kind,
                  metadata: item.metadata,
                })),
              )
              .onConflict((conflict) => conflict.columns(['import_id', 'item_key']).doNothing())
              .returning('item_key')
              .execute();

      await trx
        .updateTable('takeout_import')
        .set({
          total: sql<number>`COALESCE(total, 0) + ${inserted.length}`,
          status: ImportProgressStatusEnum.Uploading,
          error: null,
        })
        .where('id', '=', importId)
        .where('status', 'not in', [ImportProgressStatusEnum.Cancelled, ImportProgressStatusEnum.Completed])
        .execute();

      const pending = await trx
        .selectFrom('takeout_import_item')
        .select('item_key')
        .where('import_id', '=', importId)
        .where('status', 'in', [TakeoutImportItemStatus.Pending, TakeoutImportItemStatus.Uploading])
        .execute();
      return pending.map(({ item_key }) => item_key);
    });
  }

  async beginItem(importId: string, userId: string, itemKey: string, kind: TakeoutImportItemKind): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const owner = await this.lockImport(trx, importId, userId);
      if (!owner || activeImportStates.has(owner.status)) {
        return false;
      }
      const item = await trx
        .selectFrom('takeout_import_item')
        .select(['status'])
        .where('import_id', '=', importId)
        .where('item_key', '=', itemKey)
        .where('kind', '=', kind)
        .forUpdate()
        .executeTakeFirst();

      if (!item || !pendingItemStates.has(item.status as TakeoutImportItemStatus)) {
        return false;
      }

      const delta = transitionDeltas(item.status as TakeoutImportItemStatus, TakeoutImportItemStatus.Uploading);
      await trx
        .updateTable('takeout_import_item')
        .set({ status: TakeoutImportItemStatus.Uploading, error: null })
        .where('import_id', '=', importId)
        .where('item_key', '=', itemKey)
        .execute();
      await this.applyDeltas(trx, importId, delta);
      return true;
    });
  }

  async stagePhoto(
    importId: string,
    userId: string,
    itemKey: string,
    photo: IActivityImageStage & { photoKey: string },
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const owner = await this.lockImport(trx, importId, userId);
      if (!owner || activeImportStates.has(owner.status)) {
        return false;
      }
      const item = await trx
        .selectFrom('takeout_import_item')
        .select(['status', 'staged_images'])
        .where('import_id', '=', importId)
        .where('item_key', '=', itemKey)
        .forUpdate()
        .executeTakeFirst();
      if (!item || !pendingItemStates.has(item.status as TakeoutImportItemStatus)) {
        return false;
      }
      const photos = item.staged_images.filter((image) => image.photoKey !== photo.photoKey);
      if (photos.length >= 100) {
        return false;
      }
      photos.push(photo);
      await trx
        .updateTable('takeout_import_item')
        .set({ staged_images: sql`${JSON.stringify(photos)}::jsonb` })
        .where('import_id', '=', importId)
        .where('item_key', '=', itemKey)
        .execute();
      return true;
    });
  }

  // The items that failed, with what went wrong, most recent first.
  async listFailures(importId: string, userId: string): Promise<TakeoutImportFailure[]> {
    const rows = await this.db
      .selectFrom('takeout_import_item as item')
      .innerJoin('takeout_import as parent', 'parent.id', 'item.import_id')
      .select([
        'item.item_key as itemKey',
        sql<string | null>`coalesce(item.metadata ->> 'name', item.metadata ->> 'originalName')`.as('name'),
        'item.error',
      ])
      .where('parent.id', '=', importId)
      .where('parent.user_id', '=', userId)
      .where('item.status', '=', TakeoutImportItemStatus.Failed)
      .orderBy('item.updated_at', 'desc')
      .orderBy('item.item_key')
      .limit(TAKEOUT_FAILURE_LIST_LIMIT)
      .execute();
    return rows.map(({ itemKey, name, error }) => ({ itemKey, name: name || null, error: error ?? null }));
  }

  async getStagedPhotos(importId: string, userId: string, itemKey: string): Promise<IActivityImageStage[]> {
    const item = await this.db
      .selectFrom('takeout_import_item as item')
      .innerJoin('takeout_import as parent', 'parent.id', 'item.import_id')
      .select('item.staged_images')
      .where('parent.id', '=', importId)
      .where('parent.user_id', '=', userId)
      .where('item.item_key', '=', itemKey)
      .executeTakeFirst();
    return item?.staged_images ?? [];
  }

  async markQueued(importId: string, itemKey: string): Promise<void> {
    await this.db
      .updateTable('takeout_import_item')
      .set({ status: TakeoutImportItemStatus.Queued, error: null })
      .where('import_id', '=', importId)
      .where('item_key', '=', itemKey)
      .where('status', '=', TakeoutImportItemStatus.Uploading)
      .execute();
  }

  async completeItem(
    importId: string,
    itemKey: string,
    status: TakeoutImportItemTerminalStatus,
    error?: string,
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.transitionItemWithExecutor(trx, importId, itemKey, status, error);
    });
  }

  async failItem(importId: string, userId: string, itemKey: string, error: string): Promise<boolean> {
    error = error.slice(0, TAKEOUT_ITEM_ERROR_LENGTH);
    return this.db.transaction().execute(async (trx) => {
      const owner = await this.lockImport(trx, importId, userId);
      if (!owner || owner.status === ImportProgressStatusEnum.Cancelled) {
        return false;
      }
      return this.transitionItemWithExecutor(trx, importId, itemKey, TakeoutImportItemTerminalStatus.Failed, error);
    });
  }

  async failJobItem(importId: string, itemKey: string, error: string): Promise<boolean> {
    return this.db
      .transaction()
      .execute((trx) =>
        this.transitionItemWithExecutor(trx, importId, itemKey, TakeoutImportItemTerminalStatus.Failed, error),
      );
  }

  async finalize(importId: string, userId: string, extractionErrors = 0): Promise<ImportProgress | undefined> {
    const message = extractionErrors > 0 ? `${extractionErrors} archive entries could not be extracted` : null;
    await this.db.transaction().execute(async (trx) => {
      const owner = await this.lockImport(trx, importId, userId);
      if (!owner || activeImportStates.has(owner.status)) {
        return;
      }
      await trx
        .updateTable('takeout_import')
        .set({ status: ImportProgressStatusEnum.Processing, ...(message && { error: message }) })
        .where('id', '=', importId)
        .execute();
      await this.completeIfReady(trx, importId);
    });
    return this.get(importId, userId);
  }

  async cancel(importId: string, userId: string): Promise<boolean> {
    const result = await this.db
      .updateTable('takeout_import')
      .set({ status: ImportProgressStatusEnum.Cancelled })
      .where('id', '=', importId)
      .where('user_id', '=', userId)
      .where('status', 'not in', [ImportProgressStatusEnum.Completed, ImportProgressStatusEnum.Cancelled])
      .returning('id')
      .executeTakeFirst();
    return Boolean(result);
  }

  private async transitionItemWithExecutor(
    trx: KondisTransaction,
    importId: string,
    itemKey: string,
    status: TakeoutImportItemTerminalStatus,
    error?: string,
  ): Promise<boolean> {
    const item = await trx
      .selectFrom('takeout_import_item')
      .select('status')
      .where('import_id', '=', importId)
      .where('item_key', '=', itemKey)
      .forUpdate()
      .executeTakeFirst();
    if (
      !item ||
      (isTerminal(item.status as TakeoutImportItemStatus) &&
        (item.status !== TakeoutImportItemStatus.Failed || status === TakeoutImportItemTerminalStatus.Failed))
    ) {
      return false;
    }

    const delta = transitionDeltas(item.status as TakeoutImportItemStatus, toItemStatus(status));
    await trx
      .updateTable('takeout_import_item')
      .set({
        status: toItemStatus(status),
        error: status === TakeoutImportItemTerminalStatus.Failed ? (error ?? null) : null,
      })
      .where('import_id', '=', importId)
      .where('item_key', '=', itemKey)
      .execute();
    await this.applyDeltas(trx, importId, delta);
    return true;
  }

  private async applyDeltas(trx: KondisTransaction, importId: string, delta: ItemTransition): Promise<void> {
    if (!delta.uploaded && !delta.processed && !delta.failed && !delta.duplicates) {
      return;
    }
    await trx
      .updateTable('takeout_import')
      .set({
        uploaded: sql<number>`uploaded + ${delta.uploaded}`,
        processed: sql<number>`processed + ${delta.processed}`,
        failed: sql<number>`failed + ${delta.failed}`,
        duplicates: sql<number>`duplicates + ${delta.duplicates}`,
      })
      .where('id', '=', importId)
      .execute();
    await this.completeIfReady(trx, importId);
  }

  private async completeIfReady(trx: KondisTransaction, importId: string): Promise<void> {
    await trx
      .updateTable('takeout_import')
      .set({
        status: sql<ImportProgressStatus>`CASE
          WHEN status = ${ImportProgressStatusEnum.Processing} AND processed >= COALESCE(total, 0)
            THEN ${ImportProgressStatusEnum.Completed}
          ELSE status
        END`,
      })
      .where('id', '=', importId)
      .where('status', 'not in', [
        ImportProgressStatusEnum.Cancelled,
        ImportProgressStatusEnum.Failed,
        ImportProgressStatusEnum.Completed,
      ])
      .execute();
  }

  private lockImport(trx: KondisTransaction, importId: string, userId: string) {
    return trx
      .selectFrom('takeout_import')
      .select(['id', 'status'])
      .where('id', '=', importId)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
  }

  private storedArchive(row: {
    id: string;
    archive_size: string | number | null;
    archive_chunk_size: number | null;
  }): StoredTakeoutArchive[] {
    return row.archive_size === null || row.archive_chunk_size === null
      ? []
      : [{ importId: row.id, size: Number(row.archive_size), chunkSize: row.archive_chunk_size }];
  }

  private toArchive(progress: {
    archive_name: string | null;
    archive_size: string | number | null;
    archive_received: string | number;
    archive_chunk_size: number | null;
    archive_stored: boolean;
  }): TakeoutArchive | null {
    if (progress.archive_name === null || progress.archive_size === null || progress.archive_chunk_size === null) {
      return null;
    }
    return {
      name: progress.archive_name,
      size: Number(progress.archive_size),
      received: Number(progress.archive_received),
      chunkSize: progress.archive_chunk_size,
      stored: progress.archive_stored,
    };
  }

  private toProgress(progress: {
    id: string;
    user_id: string;
    source: TakeoutSource;
    status: ImportProgressStatus;
    total: number | null;
    uploaded: number;
    processed: number;
    failed: number;
    duplicates: number;
    error: string | null;
    archive_name: string | null;
    archive_size: string | number | null;
    archive_received: string | number;
    archive_chunk_size: number | null;
    archive_stored: boolean;
    created_at: Date | string;
    updated_at: Date | string;
  }): ImportProgress {
    return {
      archive: this.toArchive(progress),
      createdAt: new Date(progress.created_at),
      updatedAt: new Date(progress.updated_at),
      importId: progress.id,
      userId: progress.user_id,
      source: progress.source,
      status: progress.status,
      total: progress.total,
      uploaded: progress.uploaded,
      processed: progress.processed,
      failed: progress.failed,
      duplicates: progress.duplicates,
      error: progress.error,
    };
  }
}
