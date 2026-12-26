import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';
import { encodeIngestedImage, IMAGE_INGEST_HEADER } from 'src/utils/image-ingest';

const app = new Hono();
app.use('*', bodyLimit({ maxSize: UPLOAD_LIMITS.imageFileBytes }));
app.post('/:operation', async (context) => {
  const operation = context.req.param('operation');
  const input = Buffer.from(await context.req.arrayBuffer());
  try {
    switch (operation) {
      case 'metadata': {
        const { format, width, height } = await sharpImageProcessor.metadata(input);
        return context.json({ format, width, height });
      }
      case 'ingest': {
        const { header, body } = encodeIngestedImage(await sharpImageProcessor.ingest(input));
        return new Response(body, { headers: { [IMAGE_INGEST_HEADER]: header } });
      }
      case 'avatar':
      case 'avatar-small':
      case 'preview':
      case 'medium':
      case 'thumbnail': {
        const { data, info } = await sharpImageProcessor.transform(input, operation);
        return new Response(new Uint8Array(data), {
          headers: { 'x-image-width': String(info.width), 'x-image-height': String(info.height) },
        });
      }
      default: {
        return context.notFound();
      }
    }
  } catch {
    return context.text('Invalid or unsupported image', 422);
  }
});

const server = serve({
  fetch: app.fetch,
  hostname: process.env.KONDIS_IMAGE_PROCESSOR_HOST ?? '127.0.0.1',
  port: Number(process.env.KONDIS_IMAGE_PROCESSOR_PORT ?? '2294'),
});
process.once('SIGINT', () => server.close());
process.once('SIGTERM', () => server.close());
