import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { IMAGE_MEDIUM_SIZE, IMAGE_PREVIEW_SIZE, IMAGE_THUMBNAIL_SIZE } from 'src/constants';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } });

describe('sharpImageProcessor', () => {
  it('makes a medium size from a preview, and does not enlarge a small one', async () => {
    const landscape = await image(1440, 960).jpeg().toBuffer();
    const portrait = await image(960, 1440).jpeg().toBuffer();
    const small = await image(120, 80).jpeg().toBuffer();

    const sizes = [];
    for (const preview of [landscape, portrait, small]) {
      const { info } = await sharpImageProcessor.transform(preview, 'medium');
      sizes.push(info);
    }

    expect(sizes).toMatchObject([
      { format: 'webp', width: IMAGE_MEDIUM_SIZE, height: 720 },
      { format: 'webp', width: 720, height: IMAGE_MEDIUM_SIZE },
      { format: 'webp', width: 120, height: 80 },
    ]);
  });

  describe('ingest', () => {
    it('reads the size of a photo and makes its preview and thumbnail', async () => {
      const photo = await image(3000, 2000).jpeg().toBuffer();

      const { metadata, variants } = await sharpImageProcessor.ingest(photo);

      expect(metadata).toEqual({ format: 'jpeg', width: 3000, height: 2000 });
      expect(variants?.preview.info).toMatchObject({ format: 'jpeg', width: IMAGE_PREVIEW_SIZE, height: 960 });
      expect(variants?.thumbnail.info).toMatchObject({ format: 'webp', width: IMAGE_THUMBNAIL_SIZE, height: 167 });
      await expect(sharp(variants?.preview.data).metadata()).resolves.toMatchObject({ format: 'jpeg', width: 1440 });
      await expect(sharp(variants?.thumbnail.data).metadata()).resolves.toMatchObject({ format: 'webp', width: 250 });
    });

    it('makes the same preview and thumbnail as a transform of each', async () => {
      const photo = await image(1800, 1200).png().toBuffer();

      const { variants } = await sharpImageProcessor.ingest(photo);
      const preview = await sharpImageProcessor.transform(photo, 'preview');
      const thumbnail = await sharpImageProcessor.transform(photo, 'thumbnail');

      expect(variants?.preview.data.equals(preview.data)).toBe(true);
      expect(variants?.thumbnail.data.equals(thumbnail.data)).toBe(true);
    });

    it('does not enlarge a small photo', async () => {
      const photo = await image(120, 80).webp().toBuffer();

      const { variants } = await sharpImageProcessor.ingest(photo);

      expect(variants?.preview.info).toMatchObject({ width: 120, height: 80 });
      expect(variants?.thumbnail.info).toMatchObject({ width: 120, height: 80 });
    });

    it('returns the metadata alone for an image of a kind that is not kept', async () => {
      const animation = await image(64, 64).gif().toBuffer();

      await expect(sharpImageProcessor.ingest(animation)).resolves.toEqual({
        metadata: { format: 'gif', width: 64, height: 64 },
      });
    });

    it('keeps the metadata of a photo that it can read but not resize, and says why', async () => {
      const photo = await image(600, 400).jpeg().toBuffer();
      const cut = photo.subarray(0, Math.floor(photo.length / 2));

      const { metadata, variants, error } = await sharpImageProcessor.ingest(cut);

      expect(metadata).toEqual({ format: 'jpeg', width: 600, height: 400 });
      expect(variants).toBeUndefined();
      expect(error).toEqual(expect.any(String));
    });

    it('fails for bytes that are no image', async () => {
      await expect(sharpImageProcessor.ingest(Buffer.from('not an image'))).rejects.toThrow();
    });
  });
});
