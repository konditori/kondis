import type { ImageMetadata, ImageProcessor, ImageVariant } from 'src/contracts/image-processor';

export type ImageProcessorBinding = { fetch: (request: Request) => Promise<Response> };

export const createWorkerImageProcessor = (binding: ImageProcessorBinding): ImageProcessor => {
  const request = async (input: Buffer, operation: ImageVariant | 'metadata') => {
    const response = await binding.fetch(
      new Request(`https://images.internal/${operation}`, {
        method: 'POST',
        body: new Uint8Array(input),
      }),
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Image processor returned HTTP ${response.status} for ${operation}`);
    }
    return response;
  };

  return {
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
  };
};
