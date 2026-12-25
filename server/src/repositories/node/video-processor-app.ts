import { Hono } from 'hono';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { UnsupportedVideoError, type VideoOutputPart, type VideoProcessor } from 'src/contracts/video-processor';
import { VIDEO_IMPORTED_HEADER, VIDEO_SIZE_HEADER } from 'src/repositories/cloudflare/worker-video-processor';

const PARTS = new Set<VideoOutputPart>(['video', 'preview', 'thumbnail']);

/**
The HTTP face of a video processor, as src/repositories/cloudflare/worker-video-processor.ts calls it.
*/
export const createVideoProcessorApp = (processor: VideoProcessor): Hono => {
  const app = new Hono();
  app.put('/videos/:id', async (context) => {
    const size = Number(context.req.header(VIDEO_SIZE_HEADER));
    const body = context.req.raw.body;
    if (!Number.isSafeInteger(size) || size <= 0 || size > UPLOAD_LIMITS.videoFileBytes || !body) {
      return context.text('A video and its size are required', 400);
    }
    try {
      const imported = context.req.header(VIDEO_IMPORTED_HEADER) === 'true';
      return context.json(await processor.submit(context.req.param('id'), body, size, imported));
    } catch (error) {
      if (error instanceof UnsupportedVideoError) {
        return context.json({ error: error.message }, 422);
      }
      console.error(`Could not take video ${context.req.param('id')}:`, error);
      return context.text('The video could not be stored', 500);
    }
  });
  app.get('/videos/:id', async (context) => {
    const task = await processor.status(context.req.param('id'));
    return task ? context.json(task) : context.notFound();
  });
  app.get('/videos/:id/:part', async (context) => {
    const part = context.req.param('part') as VideoOutputPart;
    if (!PARTS.has(part)) {
      return context.notFound();
    }
    try {
      const { stream, size } = await processor.output(context.req.param('id'), part);
      return new Response(stream, { headers: { 'content-length': String(size) } });
    } catch {
      return context.notFound();
    }
  });
  app.delete('/videos/:id', async (context) => {
    try {
      await processor.remove(context.req.param('id'));
    } catch (error) {
      if (error instanceof UnsupportedVideoError) {
        return context.text(error.message, 400);
      }
      throw error;
    }
    return context.body(null, 204);
  });
  return app;
};
