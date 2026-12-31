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
const unfinishedItemStates = [
  TakeoutImportItemStatus.Pending,
  TakeoutImportItemStatus.Uploading,
  TakeoutImportItemStatus.Queued,
] as const;
const TAKEOUT_ITEM_PHOTO_LIMIT = 100;
// Items of one insert: a statement takes at most 65,535 parameters, and an item is four of them.
const INSERT_CHUNK_ITEMS = 5000;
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

// What an item was before it moved, with what the move found for it.
type MovedItem = {
  was: TakeoutImportItemStatus;
  staged_images: IActivityImageStage[] | null;
  existing_upload: string | null;
};
// Whose import an item must belong to, and the import states in which it may no longer change.
type ItemOwner = { userId: string; kind?: TakeoutImportItemKind; unless: readonly ImportProgressStatus[] };

/**
What beginning an item finds: the photos staged for it, and the user's upload of the same bytes if they already
have one. Both come back with the item's move, so that unpacking pays one round trip for the three.
*/
export type BegunTakeoutItem = { images: IActivityImageStage[]; existingUploadId?: string };

/**
An unpacked activity file, already stored, to record as an upload.
*/
export type TakeoutActivityFile = {
  itemKey: string;
  checksum: string;
  originalName: string;
  byteSize: number;
  storagePath: string;
};

/**
An item that was queued with its file. `uploadId` is missing when the user already has an upload of the same bytes.
*/
export type QueuedTakeoutActivity = { itemKey: string; images: IActivityImageStage[]; uploadId?: string };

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
        UPDATE takeout_import_item
        SET status = ${TakeoutImportItemStatus.Pending}, error = NULL
        WHERE import_id = ${importId} AND status = ${TakeoutImportItemStatus.Uploading}
      `.execute(trx);
      await this.recountUploaded(trx, importId);

      // Every pass registers all items again, while jobs finish those of the last one. An insert would wait for the
      // jobs whose items it conflicts with, and they wait for the import's row, which is locked here. So the items that
      // are there already are left out.
      const known = await trx
        .selectFrom('takeout_import_item')
        .select('item_key')
        .where('import_id', '=', importId)
        .execute();
      const registered = new Set(known.map(({ item_key }) => item_key));
      const added = items.filter(({ itemKey }) => !registered.has(itemKey));
      let inserted = 0;
      for (let offset = 0; offset < added.length; offset += INSERT_CHUNK_ITEMS) {
        const rows = await trx
          .insertInto('takeout_import_item')
          .values(
            added.slice(offset, offset + INSERT_CHUNK_ITEMS).map((item) => ({
              import_id: importId,
              item_key: item.itemKey,
              kind: item.kind,
              metadata: item.metadata,
            })),
          )
          .onConflict((conflict) => conflict.columns(['import_id', 'item_key']).doNothing())
          .returning('item_key')
          .execute();
        inserted += rows.length;
      }

      await trx
        .updateTable('takeout_import')
        .set({
          total: sql<number>`COALESCE(total, 0) + ${inserted}`,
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

  /**
  Claim an item for submission. `checksum` is that of the item's file, when it has one: the user's upload of the
  same bytes is then looked up along the way.
  */
  async beginItem(
    importId: string,
    userId: string,
    itemKey: string,
    kind: TakeoutImportItemKind,
    checksum?: string,
  ): Promise<BegunTakeoutItem | undefined> {
    const moved = await this.moveItem(importId, itemKey, TakeoutImportItemStatus.Uploading, [...pendingItemStates], {
      owner: { userId, kind, unless: [...activeImportStates] },
      checksum,
    });
    return moved && { images: moved.staged_images ?? [], existingUploadId: moved.existing_upload ?? undefined };
  }

  /**
  Record the uploads of a batch of unpacked activity files and move their pending items straight to queued. An item
  that is no longer pending, or whose import was stopped, is left out of the result and gets no upload.

  The import's own row is left alone, as every job that finishes an item waits for it: once the transaction has
  ended, `countQueuedFiles` counts what it queued.

  The transaction commits without waiting for the disk. A crash can lose the last fraction of a second of those
  commits; the items are then still pending and the extraction job unpacks them again. The archive is deleted only
  after the import is finalized, whose commit waits for everything before it.
  */
  async queueActivityFiles(
    importId: string,
    userId: string,
    files: readonly TakeoutActivityFile[],
    transaction: KondisTransaction,
  ): Promise<QueuedTakeoutActivity[]> {
    const { rows } = await sql<{
      item_key: string;
      staged_images: IActivityImageStage[] | null;
      upload_id: string | null;
    }>`
      WITH owner AS (
        SELECT id, set_config('synchronous_commit', 'off', true)
        FROM takeout_import
        WHERE id = ${importId} AND user_id = ${userId} AND status NOT IN (${sql.join([...activeImportStates])})
      ),
      file AS (
        SELECT *
        FROM ROWS FROM (
          jsonb_to_recordset(${JSON.stringify(files)}::jsonb)
            AS ("itemKey" text, checksum text, "originalName" text, "byteSize" bigint, "storagePath" text)
        ) WITH ORDINALITY AS file(item_key, checksum, original_name, byte_size, storage_path, position)
      ),
      previous AS (
        SELECT item.item_key, item.staged_images
        FROM takeout_import_item AS item
        WHERE item.import_id = (SELECT id FROM owner)
          AND item.item_key IN (SELECT item_key FROM file)
          AND item.kind = ${TakeoutImportItemKind.Activity}
          AND item.status = ${TakeoutImportItemStatus.Pending}
        ORDER BY item.item_key
        FOR UPDATE
      ),
      created AS (
        INSERT INTO upload (user_id, checksum, original_name, byte_size, storage_path)
        SELECT ${userId}::uuid, file.checksum, file.original_name, file.byte_size, file.storage_path
        FROM file JOIN previous USING (item_key)
        ORDER BY file.position
        ON CONFLICT (user_id, checksum) DO NOTHING
        RETURNING id, checksum
      ),
      moved AS (
        UPDATE takeout_import_item AS item
        SET status = ${TakeoutImportItemStatus.Queued}, error = NULL
        FROM previous
        WHERE item.import_id = ${importId} AND item.item_key = previous.item_key
      )
      SELECT file.item_key, previous.staged_images, created.id AS upload_id
      FROM file
      JOIN previous USING (item_key)
      LEFT JOIN created USING (checksum)
      ORDER BY file.position
    `.execute(transaction);
    // Two files of a batch can hold the same bytes. The upload is the first one's, and the other is its duplicate.
    const taken = new Set<string>();
    return rows.map(({ item_key, staged_images, upload_id }) => {
      const uploadId = upload_id !== null && !taken.has(upload_id) ? upload_id : undefined;
      if (uploadId) {
        taken.add(uploadId);
      }
      return { itemKey: item_key, images: staged_images ?? [], uploadId };
    });
  }

  /**
  Adds items that `queueActivityFiles` moved to the import's count of uploaded ones. A count that a crash loses here is
  made good by the next pass of the extraction, or when the import is finalized.
  */
  async countQueuedFiles(importId: string, count: number): Promise<void> {
    await sql`
      WITH setting AS (SELECT set_config('synchronous_commit', 'off', true))
      UPDATE takeout_import SET uploaded = uploaded + ${count} FROM setting WHERE id = ${importId}
    `.execute(this.db);
  }

  async stagePhoto(
    importId: string,
    userId: string,
    itemKey: string,
    photo: IActivityImageStage & { photoKey: string },
  ): Promise<boolean> {
    // One statement, so that no lock on the import outlives a round trip: every item of an import passes through
    // its row, and a lock held while the server does something else holds all of them up.
    const others = sql`
      FROM jsonb_array_elements(item.staged_images) WITH ORDINALITY AS image(value, position)
      WHERE image.value ->> 'photoKey' IS DISTINCT FROM ${photo.photoKey}
    `;
    const result = await sql`
      UPDATE takeout_import_item AS item
      SET staged_images =
        (SELECT COALESCE(jsonb_agg(image.value ORDER BY image.position), '[]'::jsonb) ${others})
        || jsonb_build_array(${JSON.stringify(photo)}::jsonb)
      FROM takeout_import AS parent
      WHERE parent.id = ${importId}
        AND parent.user_id = ${userId}
        AND parent.status NOT IN (${sql.join([...activeImportStates])})
        AND item.import_id = parent.id
        AND item.item_key = ${itemKey}
        AND item.status IN (${sql.join([...pendingItemStates])})
        AND (SELECT count(*) ${others}) < ${TAKEOUT_ITEM_PHOTO_LIMIT}
    `.execute(this.db);
    return (result.numAffectedRows ?? 0n) > 0n;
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
    await this.finishItem(importId, itemKey, status, error);
  }

  async failItem(importId: string, userId: string, itemKey: string, error: string): Promise<boolean> {
    return this.finishItem(importId, itemKey, TakeoutImportItemTerminalStatus.Failed, error, {
      userId,
      unless: [ImportProgressStatusEnum.Cancelled],
    });
  }

  async failJobItem(importId: string, itemKey: string, error: string): Promise<boolean> {
    return this.finishItem(importId, itemKey, TakeoutImportItemTerminalStatus.Failed, error);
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
      await this.recountUploaded(trx, importId);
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

  // An item that failed may still complete or turn out to be a duplicate; any other finished item stays as it is.
  private async finishItem(
    importId: string,
    itemKey: string,
    status: TakeoutImportItemTerminalStatus,
    error?: string,
    owner?: ItemOwner,
  ): Promise<boolean> {
    const failed = status === TakeoutImportItemTerminalStatus.Failed;
    const moved = await this.moveItem(
      importId,
      itemKey,
      toItemStatus(status),
      failed ? unfinishedItemStates : [...unfinishedItemStates, TakeoutImportItemStatus.Failed],
      { error: failed ? error?.slice(0, TAKEOUT_ITEM_ERROR_LENGTH) : undefined, owner },
    );
    return moved !== undefined;
  }

  /**
  Move an item from one of the `from` states to `to` and keep the import's counters in step, completing the import
  when its last item finishes. Returns the item if it moved, with the owner's upload of `checksum` when given one.

  This is one statement on purpose. Every item of an import updates the import's row, so a transaction that held
  that row's lock across several round trips made all the import's jobs queue up behind one another.
  */
  private async moveItem(
    importId: string,
    itemKey: string,
    to: TakeoutImportItemStatus,
    from: readonly TakeoutImportItemStatus[],
    { error, owner, checksum }: { error?: string; owner?: ItemOwner; checksum?: string } = {},
  ): Promise<MovedItem | undefined> {
    const terminal = sql.join([...terminalItemStates]);
    const processed = sql`${sql.lit(Number(isTerminal(to)))} - (moved.was IN (${terminal}))::int`;
    const existing =
      checksum && owner
        ? sql`(SELECT id FROM upload WHERE user_id = ${owner.userId} AND checksum = ${checksum} LIMIT 1)`
        : sql`NULL::uuid`;
    const { rows } = await sql<MovedItem>`
      WITH owner AS (
        SELECT id
        FROM takeout_import
        WHERE id = ${importId}
          ${owner ? sql`AND user_id = ${owner.userId} AND status NOT IN (${sql.join(owner.unless)}) FOR UPDATE` : sql``}
      ),
      previous AS (
        SELECT status
        FROM takeout_import_item
        WHERE import_id = (SELECT id FROM owner)
          AND item_key = ${itemKey}
          ${owner?.kind ? sql`AND kind = ${owner.kind}` : sql``}
          AND status IN (${sql.join(from)})
        FOR UPDATE
      ),
      moved AS (
        UPDATE takeout_import_item AS item
        SET status = ${to}, error = ${error ?? null}
        FROM previous
        WHERE item.import_id = ${importId}
          AND item.item_key = ${itemKey}
        RETURNING previous.status AS was, item.staged_images
      ),
      counted AS (
        UPDATE takeout_import AS parent
        SET
          uploaded = parent.uploaded + (moved.was = ${TakeoutImportItemStatus.Pending})::int,
          processed = parent.processed + ${processed},
          failed = parent.failed
            + ${sql.lit(Number(to === TakeoutImportItemStatus.Failed))}
            - (moved.was = ${TakeoutImportItemStatus.Failed})::int,
          duplicates = parent.duplicates
            + ${sql.lit(Number(to === TakeoutImportItemStatus.Duplicate))}
            - (moved.was = ${TakeoutImportItemStatus.Duplicate})::int,
          status = CASE
            WHEN parent.status = ${ImportProgressStatusEnum.Processing}
              AND parent.processed + ${processed} >= COALESCE(parent.total, 0)
              THEN ${ImportProgressStatusEnum.Completed}
            ELSE parent.status
          END
        FROM moved
        WHERE parent.id = ${importId}
      )
      SELECT was, staged_images, ${existing} AS existing_upload FROM moved
    `.execute(this.db);
    return rows[0];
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

  // An item counts as uploaded once it is no longer pending.
  private async recountUploaded(trx: KondisTransaction, importId: string): Promise<void> {
    await sql`
      UPDATE takeout_import AS parent
      SET uploaded = item.uploaded
      FROM (
        SELECT count(*)::int AS uploaded
        FROM takeout_import_item
        WHERE import_id = ${importId} AND status <> ${TakeoutImportItemStatus.Pending}
      ) AS item
      WHERE parent.id = ${importId} AND parent.uploaded <> item.uploaded
    `.execute(trx);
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
