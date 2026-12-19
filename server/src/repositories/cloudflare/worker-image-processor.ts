import type { ImageMetadata, ImageProcessor, ImageVariant } from 'src/contracts/image-processor';
import { decodeIngestedImage, IMAGE_INGEST_HEADER, isSupportedImage } from 'src/utils/image-ingest';

export type ImageProcessorBinding = { fetch: (request: Request) => Promise<Response> };

type Operation = ImageVariant | 'metadata' | 'ingest';

export const createWorkerImageProcessor = (binding: ImageProcessorBinding): ImageProcessor => {
  const send = (input: Buffer, operation: Operation) =>
    binding.fetch(
      new Request(`https://images.internal/${operation}`, {
        method: 'POST',
        body: new Uint8Array(input),
      }),
    );

  const request = async (input: Buffer, operation: Operation) => {
    const response = await send(input, operation);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Image processor returned HTTP ${response.status} for ${operation}`);
    }
    return response;
  };

  const processor: ImageProcessor = {
    async metadata(input) {
      const response = await request(input, 'metadata');
      return (await response.json()) as ImageMetadata;
    },
    async transform(input, variant) {
      const response = await request(input, variant);
      return {
        data: Buffer.from(await response.arrayBuffer()),
        info: {
          width: Number(response.headers.get('x-image-width')),
          height: Number(response.headers.get('x-image-height')),
        },
      };
    },
    async ingest(input) {
      const response = await send(input, 'ingest');
      // A processor from before it read a photo in one request: ask it for each part.
      if (response.status === 404) {
        await response.body?.cancel();
        const metadata = await processor.metadata(input);
        if (!isSupportedImage(metadata)) {
          return { metadata };
        }
        try {
          const preview = await processor.transform(input, 'preview');
          const thumbnail = await processor.transform(input, 'thumbnail');
          return { metadata, variants: { preview, thumbnail } };
        } catch (error) {
          return { metadata, error: error instanceof Error ? error.message : String(error) };
        }
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Image processor returned HTTP ${response.status} for ingest`);
      }
      return decodeIngestedImage(
        response.headers.get(IMAGE_INGEST_HEADER),
        new Uint8Array(await response.arrayBuffer()),
      );
    },
  };
  return processor;
};
