import { describe, expect, it, vi } from 'vitest';

import type { IngestedImage } from 'src/contracts/image-processor';
import { createWorkerImageProcessor } from 'src/repositories/cloudflare/worker-image-processor';
import { encodeIngestedImage, IMAGE_INGEST_HEADER } from 'src/utils/image-ingest';

const photo = Buffer.from('a photo');
const ingested: IngestedImage = {
  metadata: { format: 'jpeg', width: 4000, height: 3000 },
  variants: {
    preview: { data: Buffer.from('the preview'), info: { width: 1440, height: 1080 } },
    thumbnail: { data: Buffer.from('thumb'), info: { width: 250, height: 188 } },
  },
};

const variant = (data: string, width: number, height: number) =>
  new Response(data, { headers: { 'x-image-width': String(width), 'x-image-height': String(height) } });

const setup = (answer: (operation: string, body: Buffer) => Response) => {
  const operations: string[] = [];
  const fetch = vi.fn(async (request: Request) => {
    const operation = new URL(request.url).pathname.slice(1);
    operations.push(operation);
    return answer(operation, Buffer.from(await request.arrayBuffer()));
  });
  return { sut: createWorkerImageProcessor({ fetch }), operations };
};

describe(createWorkerImageProcessor.name, () => {
  describe('ingest', () => {
    it('sends a photo once and gets its metadata, preview and thumbnail back', async () => {
      const { sut, operations } = setup((_operation, body) => {
        expect(body.toString()).toBe('a photo');
        const { header, body: answer } = encodeIngestedImage(ingested);
        return new Response(answer, { headers: { [IMAGE_INGEST_HEADER]: header } });
      });

      await expect(sut.ingest(photo)).resolves.toEqual(ingested);

      expect(operations).toEqual(['ingest']);
    });

    it('returns the metadata alone for an image that is not kept', async () => {
      const { sut } = setup(() => {
        const { header, body } = encodeIngestedImage({ metadata: { format: 'gif', width: 10, height: 10 } });
        return new Response(body, { headers: { [IMAGE_INGEST_HEADER]: header } });
      });

      await expect(sut.ingest(photo)).resolves.toEqual({ metadata: { format: 'gif', width: 10, height: 10 } });
    });

    it('asks a processor that cannot do it in one request for each part', async () => {
      const { sut, operations } = setup((operation) => {
        switch (operation) {
          case 'metadata': {
            return Response.json({ format: 'jpeg', width: 4000, height: 3000 });
          }
          case 'preview': {
            return variant('the preview', 1440, 1080);
          }
          case 'thumbnail': {
            return variant('thumb', 250, 188);
          }
          default: {
            return new Response('Not found', { status: 404 });
          }
        }
      });

      await expect(sut.ingest(photo)).resolves.toEqual(ingested);

      expect(operations).toEqual(['ingest', 'metadata', 'preview', 'thumbnail']);
    });

    it('does not have such a processor resize an image that is not kept', async () => {
      const { sut, operations } = setup((operation) =>
        operation === 'metadata'
          ? Response.json({ format: 'gif', width: 10, height: 10 })
          : new Response('Not found', { status: 404 }),
      );

      await expect(sut.ingest(photo)).resolves.toEqual({ metadata: { format: 'gif', width: 10, height: 10 } });

      expect(operations).toEqual(['ingest', 'metadata']);
    });

    it('keeps the metadata when such a processor cannot resize the photo, and says why', async () => {
      const { sut, operations } = setup((operation) => {
        switch (operation) {
          case 'metadata': {
            return Response.json({ format: 'jpeg', width: 4000, height: 3000 });
          }
          case 'preview': {
            return new Response('Invalid or unsupported image', { status: 422 });
          }
          default: {
            return new Response('Not found', { status: 404 });
          }
        }
      });

      await expect(sut.ingest(photo)).resolves.toEqual({
        metadata: { format: 'jpeg', width: 4000, height: 3000 },
        error: 'Image processor returned HTTP 422 for preview',
      });
      expect(operations).toEqual(['ingest', 'metadata', 'preview']);
    });

    it('passes on why a photo could not be resized', async () => {
      const { sut } = setup(() => {
        const { header, body } = encodeIngestedImage({
          metadata: { format: 'jpeg', width: 10, height: 10 },
          error: 'premature end of JPEG image',
        });
        return new Response(body, { headers: { [IMAGE_INGEST_HEADER]: header } });
      });

      await expect(sut.ingest(photo)).resolves.toEqual({
        metadata: { format: 'jpeg', width: 10, height: 10 },
        error: 'premature end of JPEG image',
      });
    });

    it('fails when the processor cannot read the image', async () => {
      const { sut } = setup(() => new Response('Invalid or unsupported image', { status: 422 }));

      await expect(sut.ingest(photo)).rejects.toThrow('Image processor returned HTTP 422 for ingest');
    });
  });

  describe('transform', () => {
    it('returns the variant with its size', async () => {
      const { sut, operations } = setup(() => variant('an avatar', 512, 512));

      const { data, info } = await sut.transform(photo, 'avatar');

      expect(data.toString()).toBe('an avatar');
      expect(info).toEqual({ width: 512, height: 512 });
      expect(operations).toEqual(['avatar']);
    });

    it('fails when the processor refuses', async () => {
      const { sut } = setup(() => new Response('Invalid or unsupported image', { status: 422 }));

      await expect(sut.transform(photo, 'preview')).rejects.toThrow('Image processor returned HTTP 422 for preview');
    });
  });
});
