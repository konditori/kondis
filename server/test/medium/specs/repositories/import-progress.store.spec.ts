import { randomUUID } from 'node:crypto';

import { ImportProgressStatus, TakeoutImportItemKind, TakeoutImportItemTerminalStatus, TakeoutSource } from 'src/enum';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
