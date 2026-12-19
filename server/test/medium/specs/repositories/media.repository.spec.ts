import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { MediaRepository } from 'src/repositories/media.repository';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const file = (imageId: string, variant: 'original' | 'preview' | 'thumbnail', bytes: number) => ({
  image_id: imageId,
  variant,
  storage_path: `images/${imageId}/${variant}-${bytes}`,
  mime_type: variant === 'thumbnail' ? 'image/webp' : 'image/jpeg',
  byte_size: bytes,
  width: bytes,
  height: bytes,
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

    it('does nothing without files', async () => {
      const { sut } = await setup();

      await expect(sut.upsertFiles([])).resolves.toBeUndefined();
    });
  });
});
