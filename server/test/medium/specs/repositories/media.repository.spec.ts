import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ActivityImageUpdate } from 'src/db/schema';
import { MediaRepository } from 'src/repositories/media.repository';
import { SocialRepository } from 'src/repositories/social.repository';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

type Variant = 'original' | 'preview' | 'thumbnail';

const file = (imageId: string, variant: Variant, bytes: number) => ({
  image_id: imageId,
  variant,
  storage_path: `images/${imageId}/${variant}-${bytes}`,
  mime_type: variant === 'thumbnail' ? 'image/webp' : 'image/jpeg',
  byte_size: bytes,
  width: bytes,
  height: bytes,
});

const newUpload = async (sut: MediaRepository, activityId: string, checksum: string) =>
  sut.create({
    activity_id: activityId,
    kind: 'video',
    checksum: `upload:${checksum}`,
    original_name: 'ride.mov',
    caption: null,
    sort_order: 0,
    status: 'uploading',
    processing_version: 1,
    upload_size: 10,
    upload_chunk_size: 4,
    upload_received: 0,
  });

describe(MediaRepository.name, () => {
  let db: KondisDatabase;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser();
    const activityId = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'with photos');
    const sut = new MediaRepository(db);
    const newImage = (checksum: string) =>
      sut.create({
        activity_id: activityId,
        checksum: checksum.repeat(64),
        original_name: 'finish.jpg',
        caption: null,
        sort_order: 0,
        status: 'pending',
        processing_version: 1,
      });
    const stored = async (imageId: string) => {
      const files = await sut.getFiles(imageId);
      return files
        .map(({ variant, storage_path, byte_size, width }) => ({ variant, storage_path, byte_size, width }))
        .toSorted((a, b) => a.variant.localeCompare(b.variant));
    };
    return { file, newImage, stored, sut };
  };

  describe('upsertFiles', () => {
    it('stores every file of a photo in one call', async () => {
      const { file, newImage, stored, sut } = await setup();
      const image = await newImage('a');

      await sut.upsertFiles([
        file(image.id, 'original', 900),
        file(image.id, 'preview', 80),
        file(image.id, 'thumbnail', 5),
      ]);

      await expect(stored(image.id)).resolves.toEqual([
        { variant: 'original', storage_path: `images/${image.id}/original-900`, byte_size: 900, width: 900 },
        { variant: 'preview', storage_path: `images/${image.id}/preview-80`, byte_size: 80, width: 80 },
        { variant: 'thumbnail', storage_path: `images/${image.id}/thumbnail-5`, byte_size: 5, width: 5 },
      ]);
    });

    it('replaces the file a photo already has in a variant and keeps its other files', async () => {
      const { file, newImage, stored, sut } = await setup();
      const image = await newImage('a');
      const other = await newImage('b');
      await sut.upsertFiles([file(image.id, 'original', 900), file(image.id, 'preview', 80)]);
      await sut.upsertFile(file(other.id, 'preview', 70));

      await sut.upsertFiles([file(image.id, 'preview', 81), file(image.id, 'thumbnail', 6)]);

      await expect(stored(image.id)).resolves.toEqual([
        { variant: 'original', storage_path: `images/${image.id}/original-900`, byte_size: 900, width: 900 },
        { variant: 'preview', storage_path: `images/${image.id}/preview-81`, byte_size: 81, width: 81 },
        { variant: 'thumbnail', storage_path: `images/${image.id}/thumbnail-6`, byte_size: 6, width: 6 },
      ]);
      await expect(stored(other.id)).resolves.toEqual([
        { variant: 'preview', storage_path: `images/${other.id}/preview-70`, byte_size: 70, width: 70 },
      ]);
    });
  });

  describe('listReadyWithFiles', () => {
    it('lists the ready photos of the activities in their order, with the files of each', async () => {
      const { file, newImage, sut } = await setup();
      const [second, first, pending] = [await newImage('a'), await newImage('b'), await newImage('c')];
      await sut.update(second.id, { status: 'ready', sort_order: 2 });
      await sut.update(first.id, { status: 'ready', sort_order: 1 });
      await sut.upsertFiles([
        file(first.id, 'original', 900),
        file(first.id, 'preview', 80),
        file(pending.id, 'original', 700),
      ]);

      const images = await sut.listReadyWithFiles([first.activity_id, crypto.randomUUID()]);

      expect(images.map(({ id }) => id)).toEqual([first.id, second.id]);
      expect(images[0]?.files.toSorted((a, b) => a.variant.localeCompare(b.variant))).toEqual([
        { variant: 'original', storage_path: `images/${first.id}/original-900` },
        { variant: 'preview', storage_path: `images/${first.id}/preview-80` },
      ]);
      expect(images[1]?.files).toEqual([]);
    });
  });

  describe('listUnfinishedVideos', () => {
    it('lists the videos of the activity that have arrived and are not ready, in their order', async () => {
      const { newImage, sut } = await setup();
      const photo = await newImage('a');
      const video = async (checksum: string, activityId: string, changes: ActivityImageUpdate) => {
        const { id } = await newUpload(sut, activityId, checksum);
        await sut.update(id, changes);
        return id;
      };
      const failed = await video('a', photo.activity_id, { status: 'failed', sort_order: 3 });
      const pending = await video('b', photo.activity_id, { status: 'pending', sort_order: 2 });
      const processing = await video('c', photo.activity_id, { status: 'processing', sort_order: 1 });
      await video('d', photo.activity_id, { status: 'uploading' });
      await video('e', photo.activity_id, { status: 'ready' });
      const factory = createMediumFactory(db);
      const stranger = await factory.newUser();
      const other = await factory.newActivity(stranger.id, new Date('2024-01-02T08:00:00.000Z'), 'another');
      await video('f', other, { status: 'pending' });

      const videos = await sut.listUnfinishedVideos(photo.activity_id);

      expect(videos.map(({ id }) => id)).toEqual([processing, pending, failed]);
    });
  });

  describe('getIdsWithoutThumbnail', () => {
    it('gives the failed and the ready photos without a thumbnail, a page at a time', async () => {
      const { file, newImage, sut } = await setup();
      const photo = async (checksum: string, status: 'pending' | 'ready' | 'failed', ...variants: Variant[]) => {
        const { id } = await newImage(checksum);
        await sut.update(id, { status });
        await sut.upsertFiles(variants.map((variant) => file(id, variant, 5)));
        return id;
      };
      const broken = [
        await photo('a', 'failed', 'original'),
        await photo('b', 'failed', 'original', 'preview'),
        await photo('c', 'failed'),
        await photo('d', 'ready', 'original'),
      ].toSorted();
      await photo('e', 'ready', 'original', 'preview', 'thumbnail');
      await photo('f', 'pending', 'original');

      const first = await sut.getIdsWithoutThumbnail({ limit: 3 });
      expect(first).toEqual(broken.slice(0, 3));
      const second = await sut.getIdsWithoutThumbnail({ limit: 3, after: first.at(-1) });
      expect(second).toEqual(broken.slice(3));
      await expect(sut.getIdsWithoutThumbnail({ limit: 3, after: second.at(-1) })).resolves.toEqual([]);
    });
  });

  describe('updateUnlessReady', () => {
    it('leaves a photo alone that another job has finished', async () => {
      const { newImage, sut } = await setup();
      const [ready, pending] = [await newImage('a'), await newImage('b')];
      await sut.update(ready.id, { status: 'ready' });

      await sut.updateUnlessReady(ready.id, { status: 'failed', error: 'late' });
      await sut.updateUnlessReady(pending.id, { status: 'failed', error: 'unreadable' });

      await expect(sut.getById(ready.id)).resolves.toMatchObject({ status: 'ready', error: null });
      await expect(sut.getById(pending.id)).resolves.toMatchObject({ status: 'failed', error: 'unreadable' });
    });
  });

  describe('getViewableFile', () => {
    it('gives a photo to exactly those who may see its activity', async () => {
      const factory = createMediumFactory(db);
      const [owner, follower, stranger, blocked, blocking] = await Promise.all(
        Array.from({ length: 5 }, () => factory.newUser()),
      );
      const activityId = await factory.newActivity(owner.id, new Date('2024-01-01T08:00:00.000Z'), 'with a photo');
      const sut = new MediaRepository(db);
      const image = await sut.create({
        activity_id: activityId,
        checksum: 'a'.repeat(64),
        original_name: 'finish.jpg',
        caption: null,
        sort_order: 0,
        status: 'ready',
        processing_version: 1,
      });
      await sut.upsertFiles([file(image.id, 'original', 900), file(image.id, 'thumbnail', 5)]);
      const follow = (follower_id: string) => ({ follower_id, followee_id: owner.id });
      await db
        .insertInto('user_follow')
        .values([follow(follower.id), follow(blocked.id), follow(blocking.id)])
        .execute();
      await db
        .insertInto('user_block')
        .values([
          { blocker_id: owner.id, blocked_id: blocked.id },
          { blocker_id: blocking.id, blocked_id: owner.id },
        ])
        .execute();

      const social = new SocialRepository(db);
      const viewers = Object.entries({ owner, follower, stranger, blocked, blocking });
      const visible = await Promise.all(
        viewers.map(async ([name, { id }]) => {
          const found = await sut.getViewableFile(image.id, 'thumbnail', id);
          const activity = await social.canViewActivity(activityId, id);
          return { name, path: found?.storage_path, activity: Boolean(activity) };
        }),
      );

      const path = `images/${image.id}/thumbnail-5`;
      expect(visible).toEqual([
        { name: 'owner', path, activity: true },
        { name: 'follower', path, activity: true },
        { name: 'stranger', path: undefined, activity: false },
        { name: 'blocked', path: undefined, activity: false },
        { name: 'blocking', path: undefined, activity: false },
      ]);
      await expect(sut.getViewableFile(image.id, 'preview', owner.id)).resolves.toBeUndefined();
      await expect(sut.getViewableFile(crypto.randomUUID(), 'thumbnail', owner.id)).resolves.toBeUndefined();
    });
  });

  describe('video uploads', () => {
    it('moves an upload on only from the offset it has reached', async () => {
      const factory = createMediumFactory(db);
      const user = await factory.newUser();
      const activityId = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'with a video');
      const sut = new MediaRepository(db);
      const video = await newUpload(sut, activityId, 'a');

      await expect(sut.advanceUpload(video.id, 0, 4)).resolves.toMatchObject({ upload_received: 4 });
      // The same chunk again, as from a client that lost the answer, or a request that lost a race.
      await expect(sut.advanceUpload(video.id, 0, 4)).resolves.toBeUndefined();
      await expect(sut.advanceUpload(video.id, 8, 2)).resolves.toBeUndefined();
      await expect(sut.advanceUpload(video.id, 4, 4)).resolves.toMatchObject({ upload_received: 8 });
    });

    it('takes no chunks once an upload is complete', async () => {
      const factory = createMediumFactory(db);
      const user = await factory.newUser();
      const activityId = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'with a video');
      const sut = new MediaRepository(db);
      const video = await newUpload(sut, activityId, 'b');
      await sut.update(video.id, { status: 'pending' });

      await expect(sut.advanceUpload(video.id, 0, 4)).resolves.toBeUndefined();
    });

    it('lists uploads nobody has sent a chunk to since the cutoff', async () => {
      const factory = createMediumFactory(db);
      const user = await factory.newUser();
      const activityId = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'with videos');
      const sut = new MediaRepository(db);
      const stale = await newUpload(sut, activityId, 'c');
      const finished = await newUpload(sut, activityId, 'd');
      await sut.update(finished.id, { status: 'ready' });
      const fresh = await newUpload(sut, activityId, 'e');
      const cutoff = new Date();
      await sut.advanceUpload(fresh.id, 0, 4);

      const abandoned = await sut.listAbandonedUploads(cutoff);

      expect(abandoned.map(({ id }) => id)).toEqual([stale.id]);
    });

    it('keeps videos out of the photo thumbnail backfill', async () => {
      const factory = createMediumFactory(db);
      const user = await factory.newUser();
      const activityId = await factory.newActivity(user.id, new Date('2024-01-01T08:00:00.000Z'), 'with a video');
      const sut = new MediaRepository(db);
      const video = await newUpload(sut, activityId, 'f');
      await sut.update(video.id, { status: 'ready' });

      await expect(sut.getIdsWithoutThumbnail({ limit: 10 })).resolves.toEqual([]);
    });
  });
});
