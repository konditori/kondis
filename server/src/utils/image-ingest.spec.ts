import { describe, expect, it } from 'vitest';

import type { IngestedImage } from 'src/contracts/image-processor';
import { decodeIngestedImage, encodeIngestedImage, isSupportedImage } from 'src/utils/image-ingest';

const ingested: IngestedImage = {
  metadata: { format: 'jpeg', width: 4000, height: 3000 },
  variants: {
    preview: { data: Buffer.from('the preview'), info: { width: 1440, height: 1080 } },
    thumbnail: { data: Buffer.from('thumb'), info: { width: 250, height: 188 } },
  },
};

describe('isSupportedImage', () => {
  it('keeps the formats a photo may have', () => {
    for (const format of ['jpeg', 'png', 'webp', 'heif', 'avif']) {
      expect(isSupportedImage({ format, width: 10, height: 10 })).toBe(true);
    }
  });

  it('refuses another format, and an image without a size', () => {
    expect(isSupportedImage({ format: 'gif', width: 10, height: 10 })).toBe(false);
    expect(isSupportedImage({ format: 'svg', width: 10, height: 10 })).toBe(false);
    expect(isSupportedImage({ width: 10, height: 10 })).toBe(false);
    expect(isSupportedImage({ format: 'jpeg', width: 0, height: 10 })).toBe(false);
    expect(isSupportedImage({ format: 'jpeg', width: 10 })).toBe(false);
  });
});

describe('an ingested image over HTTP', () => {
  it('arrives as it was sent', () => {
    const { header, body } = encodeIngestedImage(ingested);

    expect(body).toHaveLength('the preview'.length + 'thumb'.length);
    expect(decodeIngestedImage(header, body)).toEqual(ingested);
  });

  it('keeps each variant apart when the body sits inside a larger buffer', () => {
    const { header, body } = encodeIngestedImage(ingested);
    const padded = new Uint8Array(body.length + 8);
    padded.set(body, 5);

    const { variants } = decodeIngestedImage(header, padded.subarray(5, 5 + body.length));

    expect(variants?.preview.data.toString()).toBe('the preview');
    expect(variants?.thumbnail.data.toString()).toBe('thumb');
  });

  it('sends the metadata alone for an image that is not kept', () => {
    const { header, body } = encodeIngestedImage({ metadata: { format: 'gif', width: 10, height: 10 } });

    expect(body).toHaveLength(0);
    expect(decodeIngestedImage(header, body)).toEqual({ metadata: { format: 'gif', width: 10, height: 10 } });
  });

  it('says why a photo has no preview or thumbnail, on one line of plain characters', () => {
    const metadata = { format: 'jpeg', width: 10, height: 10 };
    const error = `VipsJpeg: premature end of JPEG image\n${'é'.repeat(3)} ${'x'.repeat(600)}`;

    const { header, body } = encodeIngestedImage({ metadata, error });
    const decoded = decodeIngestedImage(header, body);

    expect(header).toMatch(/^[\u{20}-\u{7E}]+$/u);
    expect(decoded.variants).toBeUndefined();
    expect(decoded.error).toHaveLength(500);
    // The line break and the letters outside ASCII became one space.
    expect(decoded.error).toMatch(/^VipsJpeg: premature end of JPEG image {2}x{5}/);
  });

  it('describes only the format and size of the original', () => {
    const metadata = { format: 'jpeg', width: 10, height: 10, exif: Buffer.from('where it was taken') };

    const { header } = encodeIngestedImage({ metadata });

    expect(JSON.parse(header)).toEqual({ metadata: { format: 'jpeg', width: 10, height: 10 } });
  });

  it('refuses an answer without a description', () => {
    expect(() => decodeIngestedImage(null, new Uint8Array(0))).toThrow('did not describe');
    expect(() => decodeIngestedImage('{}', new Uint8Array(0))).toThrow('did not describe');
  });

  it('refuses a body that is not the size the description gives', () => {
    const { header, body } = encodeIngestedImage(ingested);

    expect(() => decodeIngestedImage(header, body.subarray(1))).toThrow('did not send');
    expect(() => decodeIngestedImage(header, new Uint8Array(body.length + 1))).toThrow('did not send');
  });

  it('refuses a description with one variant or with a size that is not a count', () => {
    const { body } = encodeIngestedImage(ingested);
    const metadata = { format: 'jpeg', width: 10, height: 10 };
    const preview = { width: 1, height: 1, bytes: body.length };

    expect(() => decodeIngestedImage(JSON.stringify({ metadata, preview }), body)).toThrow('did not send');
    expect(() =>
      decodeIngestedImage(
        JSON.stringify({ metadata, preview: { ...preview, bytes: -1 }, thumbnail: { ...preview, bytes: 1 } }),
        body,
      ),
    ).toThrow('did not send');
  });
});
