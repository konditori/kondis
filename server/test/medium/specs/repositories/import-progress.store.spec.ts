import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';

import { ImportProgressStatus, TakeoutImportItemKind, TakeoutImportItemTerminalStatus, TakeoutSource } from 'src/enum';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const file = (itemKey: string, checksum = itemKey) => ({
  itemKey,
  checksum,
  originalName: `${itemKey}.fit`,
  byteSize: 7,
  storagePath: `activities/${checksum}.fit`,
});

describe(TakeoutRepository.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db.destroy();
  });
  const setup = async () => {
    const store = new TakeoutRepository(db);
    const user = await createMediumFactory(db).newUser();
    const id = randomUUID();
    await store.create(id, user.id);
    const items = ['a', 'b', 'c'].map((itemKey) => ({ itemKey, kind: TakeoutImportItemKind.Activity, metadata: {} }));
    await store.registerItems(id, user.id, items);
    return { store, user, id, items };
  };

  const queue = (store: TakeoutRepository, id: string, userId: string, files: ReturnType<typeof file>[]) =>
    db.transaction().execute((trx) => store.queueActivityFiles(id, userId, files, trx));

  const countBlocked = async () => {
    const { rows } = await sql<{ blocked: number }>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
    `.execute(db);
    return rows[0].blocked;
  };

  it('registers more items than one statement can take', async () => {
    const { store, user, id } = await setup();
    const items = Array.from({ length: 17_000 }, (_, index) => ({
      itemKey: `activity-${index}`,
      kind: TakeoutImportItemKind.Activity,
      metadata: {},
    }));

    await expect(store.registerItems(id, user.id, items)).resolves.toHaveLength(items.length + 3);
    await expect(store.get(id, user.id)).resolves.toMatchObject({ total: items.length + 3 });
  });

  it('counts only the new items when an archive is registered again, and keeps what became of the others', async () => {
    const { store, user, id, items } = await setup();
    await queue(store, id, user.id, [file('a'), file('b')]);
    await store.completeItem(id, 'a', TakeoutImportItemTerminalStatus.Completed);
    await store.beginItem(id, user.id, 'c', TakeoutImportItemKind.Activity);
    const added = { itemKey: 'd', kind: TakeoutImportItemKind.Activity, metadata: {} };

    // The server that was submitting the third item is gone, so that item is up again.
    const pending = await store.registerItems(id, user.id, [...items, added, added]);

    expect(pending.toSorted()).toEqual(['c', 'd']);
    await expect(store.get(id, user.id)).resolves.toMatchObject({ total: 4, uploaded: 2, processed: 1 });
  });

  // Every pass of the unpacking registers the archive's items again, while the files of the last pass are parsed. A
  // finished item is locked first and the import's row after it. Registering takes the import's row first, so it must
  // not wait for an item then. Holding the import's row here stops both halfway.
  it('registers the items again without a deadlock while one of them is finished', async () => {
    const { store, user, id, items } = await setup();
    await queue(store, id, user.id, [file('a'), file('b')]);
    const hold = await db.startTransaction().execute();
    try {
      await hold.selectFrom('takeout_import').select('id').where('id', '=', id).forUpdate().execute();
      const registered = store.registerItems(id, user.id, items);
      await expect.poll(countBlocked).toBe(1);
      const finished = store.completeItem(id, 'b', TakeoutImportItemTerminalStatus.Completed);
      const both = Promise.allSettled([registered, finished]);
      await expect.poll(countBlocked).toBe(2);
      await hold.commit().execute();

      await expect(both).resolves.toEqual([
        { status: 'fulfilled', value: ['c'] },
        { status: 'fulfilled', value: undefined },
      ]);
      await expect(store.get(id, user.id)).resolves.toMatchObject({ total: 3, uploaded: 2, processed: 1, failed: 0 });
    } finally {
      if (!hold.isCommitted) {
        await hold.rollback().execute();
      }
    }
  });

  it('claims each concurrent upload once and counts terminal notifications once', async () => {
    const { store, user, id } = await setup();
    const claims = await Promise.all(
      Array.from({ length: 8 }, () => store.beginItem(id, user.id, 'a', TakeoutImportItemKind.Activity)),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    await store.finalize(id, user.id);
    await Promise.all(
      Array.from({ length: 8 }, () => store.completeItem(id, 'a', TakeoutImportItemTerminalStatus.Completed)),
    );
    await store.completeItem(id, 'b', TakeoutImportItemTerminalStatus.Duplicate);
    await store.failItem(id, user.id, 'c', 'Invalid activity');
    await expect(store.get(id, user.id)).resolves.toMatchObject({
      status: 'completed',
      total: 3,
      uploaded: 3,
      processed: 3,
      failed: 1,
      duplicates: 1,
    });
    const failedItem = await db
      .selectFrom('takeout_import_item')
      .select(['status', 'error'])
      .where('import_id', '=', id)
      .where('item_key', '=', 'c')
      .executeTakeFirstOrThrow();
    expect(failedItem).toEqual({ status: 'failed', error: 'Invalid activity' });
  });

  describe('queueActivityFiles', () => {
    it('records an upload for each pending item and moves it to queued with its photos', async () => {
      const { store, user, id } = await setup();
      const photo = {
        photoKey: 'p',
        originalName: 'p.jpg',
        storagePath: 'temporary/p',
        checksum: 'c',
        caption: '',
        sortOrder: 0,
      };
      await store.stagePhoto(id, user.id, 'b', photo);

      const queued = await queue(store, id, user.id, [file('b'), file('a')]);

      expect(queued).toEqual([
        { itemKey: 'b', images: [expect.objectContaining({ checksum: 'c' })], uploadId: expect.any(String) },
        { itemKey: 'a', images: [], uploadId: expect.any(String) },
      ]);
      const items = await db
        .selectFrom('takeout_import_item')
        .select(['item_key', 'status'])
        .where('import_id', '=', id)
        .orderBy('item_key')
        .execute();
      expect(items.map(({ status }) => status)).toEqual(['queued', 'queued', 'pending']);
      const uploads = await db
        .selectFrom('upload')
        .select(['id', 'user_id', 'original_name', 'storage_path'])
        .where('checksum', '=', 'b')
        .execute();
      expect(uploads).toEqual([
        { id: queued[0].uploadId, user_id: user.id, original_name: 'b.fit', storage_path: 'activities/b.fit' },
      ]);
    });

    it('gives an upload to only the first of two files with the same bytes, and none to one uploaded before', async () => {
      const { store, user, id } = await setup();
      await queue(store, id, user.id, [file('a', 'same')]);

      const twice = await queue(store, id, user.id, [file('b', 'twice'), file('c', 'twice')]);
      expect(twice.map(({ uploadId }) => uploadId !== undefined)).toEqual([true, false]);

      await store.registerItems(id, user.id, [{ itemKey: 'd', kind: TakeoutImportItemKind.Activity, metadata: {} }]);
      await expect(queue(store, id, user.id, [file('d', 'same')])).resolves.toEqual([
        { itemKey: 'd', images: [], uploadId: undefined },
      ]);
    });

    it('leaves out items that are not pending, and all of an import that was stopped or is not the user’s', async () => {
      const { store, user, id } = await setup();
      const other = await createMediumFactory(db).newUser();
      await expect(queue(store, id, other.id, [file('a')])).resolves.toEqual([]);

      await queue(store, id, user.id, [file('a')]);
      await expect(queue(store, id, user.id, [file('a', 'again'), file('b')])).resolves.toMatchObject([
        { itemKey: 'b' },
      ]);
      await store.cancel(id, user.id);
      await expect(queue(store, id, user.id, [file('c')])).resolves.toEqual([]);

      const uploads = await db.selectFrom('upload').select('checksum').orderBy('checksum').execute();
      expect(uploads.map(({ checksum }) => checksum)).toEqual(['a', 'b']);
    });

    it('counts what was queued, and makes good a count that was lost', async () => {
      const { store, user, id } = await setup();
      await queue(store, id, user.id, [file('a'), file('b')]);
      await store.countQueuedFiles(id, 2);
      await expect(store.get(id, user.id)).resolves.toMatchObject({ uploaded: 2 });

      // The server stopped between queueing this one and counting it.
      await queue(store, id, user.id, [file('c')]);
      await store.finalize(id, user.id);
      await expect(store.get(id, user.id)).resolves.toMatchObject({ uploaded: 3, processed: 0 });
    });
  });

  it('lists failed items with their names and keeps each error short', async () => {
    const { store, user, id } = await setup();
    await store.registerItems(id, user.id, [
      {
        itemKey: 'named',
        kind: TakeoutImportItemKind.Activity,
        metadata: { name: 'Morning run', originalName: 'a.fit' },
      },
    ]);
    await store.failItem(id, user.id, 'named', `<html>${'x'.repeat(10_000)}</html>`);
    await store.failItem(id, user.id, 'a', 'Request failed (403)');
    const other = await createMediumFactory(db).newUser();

    const failures = await store.listFailures(id, user.id);
    expect(failures).toHaveLength(2);
    expect(failures).toContainEqual({ itemKey: 'a', name: null, error: 'Request failed (403)' });
    const named = failures.find(({ itemKey }) => itemKey === 'named');
    expect(named?.name).toBe('Morning run');
    expect(named?.error).toHaveLength(4096);
    await expect(store.listFailures(id, other.id)).resolves.toEqual([]);
  });

  it('finalizes after jobs finish and preserves extraction errors', async () => {
    const { store, user, id } = await setup();
    for (const key of ['a', 'b', 'c']) {
      await store.completeItem(id, key, TakeoutImportItemTerminalStatus.Completed);
    }
    await expect(store.get(id, user.id)).resolves.toMatchObject({ status: 'uploading' });
    await store.finalize(id, user.id, 1);
    await expect(store.get(id, user.id)).resolves.toMatchObject({
      status: 'completed',
      processed: 3,
      error: '1 archive entries could not be extracted',
    });
    await expect(
      store.registerItems(id, user.id, [{ itemKey: 'late', kind: TakeoutImportItemKind.Activity, metadata: {} }]),
    ).resolves.toEqual([]);
    await expect(store.get(id, user.id)).resolves.toMatchObject({ total: 3 });
  });

  it('resumes only pending and interrupted claims, without resubmitting queued jobs', async () => {
    const { store, user, id, items } = await setup();
    await store.beginItem(id, user.id, 'a', TakeoutImportItemKind.Activity);
    await store.markQueued(id, 'a');
    await store.beginItem(id, user.id, 'b', TakeoutImportItemKind.Activity);
    const pending = await store.registerItems(id, user.id, items);
    expect(pending.toSorted()).toEqual(['b', 'c']);
    await expect(store.get(id, user.id)).resolves.toMatchObject({ total: 3, uploaded: 1, processed: 0 });
  });

  it('can retry a failed claim before finalization without double counting', async () => {
    const { store, user, id } = await setup();
    await store.failItem(id, user.id, 'a', 'Temporary failure');
    expect(await store.beginItem(id, user.id, 'a', TakeoutImportItemKind.Activity)).toEqual({ images: [] });
    await store.completeItem(id, 'a', TakeoutImportItemTerminalStatus.Completed);
    await expect(store.get(id, user.id)).resolves.toMatchObject({ uploaded: 1, processed: 1, failed: 0 });
  });

  it('rejects other users and new work after cancellation, despite late completions', async () => {
    const { store, user, id, items } = await setup();
    const other = await createMediumFactory(db).newUser();
    await expect(store.get(id, other.id)).resolves.toBeUndefined();
    await expect(store.registerItems(id, other.id, items)).resolves.toEqual([]);
    await expect(store.beginItem(id, other.id, 'a', TakeoutImportItemKind.Activity)).resolves.toBeUndefined();
    await expect(store.cancel(id, other.id)).resolves.toBe(false);
    await store.beginItem(id, user.id, 'a', TakeoutImportItemKind.Activity);
    await store.cancel(id, user.id);
    await store.completeItem(id, 'a', TakeoutImportItemTerminalStatus.Completed);
    await expect(store.beginItem(id, user.id, 'b', TakeoutImportItemKind.Activity)).resolves.toBeUndefined();
    await store.finalize(id, user.id);
    await expect(store.get(id, user.id)).resolves.toMatchObject({ status: 'cancelled', uploaded: 1, processed: 1 });
  });

  it('finds the upload of the same bytes when it begins an item, for its owner alone', async () => {
    const { store, user, id } = await setup();
    const other = await createMediumFactory(db).newUser();
    const upload = (userId: string, checksum: string) =>
      db
        .insertInto('upload')
        .values({ user_id: userId, checksum, original_name: 'run.gpx', byte_size: 1, storage_path: `${userId}.gpx` })
        .returning('id')
        .executeTakeFirstOrThrow();
    const mine = await upload(user.id, 'same-bytes');
    await upload(other.id, 'other-bytes');

    await expect(store.beginItem(id, user.id, 'a', TakeoutImportItemKind.Activity, 'same-bytes')).resolves.toEqual({
      images: [],
      existingUploadId: mine.id,
    });
    await expect(store.beginItem(id, user.id, 'b', TakeoutImportItemKind.Activity, 'other-bytes')).resolves.toEqual({
      images: [],
    });
  });

  it('checkpoints photo associations across scans, scoped to the owner and pending item', async () => {
    const { store, user, id, items } = await setup();
    const other = await createMediumFactory(db).newUser();
    const photo = {
      photoKey: 'media/photo.png',
      storagePath: 'temporary/photo.png',
      checksum: 'abc',
      originalName: 'photo.png',
      caption: 'Synthetic',
      sortOrder: 0,
    };
    await expect(store.stagePhoto(id, other.id, 'a', photo)).resolves.toBe(false);
    await expect(store.stagePhoto(id, user.id, 'missing', photo)).resolves.toBe(false);
    await expect(store.stagePhoto(id, user.id, 'a', photo)).resolves.toBe(true);
    await expect(store.stagePhoto(id, user.id, 'a', photo)).resolves.toBe(true);
    await store.registerItems(id, user.id, items);
    await expect(store.beginItem(id, other.id, 'a', TakeoutImportItemKind.Activity)).resolves.toBeUndefined();
    await expect(store.beginItem(id, user.id, 'a', TakeoutImportItemKind.Activity)).resolves.toEqual({
      images: [photo],
    });
    await expect(store.stagePhoto(id, user.id, 'a', photo)).resolves.toBe(false);
    await store.cancel(id, user.id);
    await expect(store.stagePhoto(id, user.id, 'b', photo)).resolves.toBe(false);
  });

  it('releases the chunks of finished imports and gives up on abandoned uploads', async () => {
    const store = new TakeoutRepository(db);
    const user = await createMediumFactory(db).newUser();
    const [stale, fresh, finished] = [randomUUID(), randomUUID(), randomUUID()];
    // Inserted with an old updated_at: the trigger sets it on every update.
    await db
      .insertInto('takeout_import')
      .values({
        id: stale,
        user_id: user.id,
        status: ImportProgressStatus.Receiving,
        archive_name: 'a.zip',
        archive_size: 40,
        archive_chunk_size: 16,
        archive_stored: true,
        updated_at: new Date('2026-01-01T00:00:00Z'),
      })
      .execute();
    // Another user's upload: starting one cancels the same user's unfinished uploads.
    const other = await createMediumFactory(db).newUser();
    await store.createArchive(fresh, other.id, TakeoutSource.Strava, { name: 'b.zip', size: 40, chunkSize: 16 });
    await db
      .insertInto('takeout_import')
      .values({
        id: finished,
        user_id: user.id,
        status: ImportProgressStatus.Completed,
        archive_name: 'c.zip',
        archive_size: 8,
        archive_chunk_size: 16,
        archive_stored: true,
      })
      .execute();

    const released = await store.releaseArchives(new Date('2026-06-01T00:00:00Z'), 'Expired');

    expect(released.map(({ importId }) => importId).toSorted()).toEqual([stale, finished].toSorted());
    await expect(store.get(stale, user.id)).resolves.toMatchObject({ status: 'failed', error: 'Expired' });
    await expect(store.get(fresh, other.id)).resolves.toMatchObject({
      status: 'receiving',
      archive: { name: 'b.zip', size: 40, received: 0, chunkSize: 16, stored: true },
    });
  });
});
